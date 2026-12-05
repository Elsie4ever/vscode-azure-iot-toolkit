// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { buildDoPrompt, draftDoReply, GenerationContext } from "../../src/wot/core/ai/doGeneration";
import { deviceTypeGroups, ruleClass } from "../../src/wot/core/summary/rules";
import { toObservation } from "../../src/wot/core/samples/observation";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { DataSummary } from "../../src/wot/core/summary/model";
import { summarizeObservations } from "../../src/wot/core/summary/summarize";
import { buildSummaryView, withDeviceTypes } from "../../src/wot/core/summary/view";
import { readSampleRecords } from "../../src/wot/core/telemetry/source";
import { createModelValidator } from "../../src/wot/core/validate";
import { textChunks } from "./telemetry.test";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const codec = createDataSummaryCodec(JSON.parse(read("resources\\wot\\data-summary.schema.json")));
const validateModel = createModelValidator(JSON.parse(read("resources\\wot\\tm-json-schema-validation.json")));
const context: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };

/** Device types sending labelled messages inside one shared envelope, like an IoT Hub with several kinds of simulated devices. */
const kinds: { [asset: string]: { devices: string[]; model: string; messages: { [type: string]: string[] } } } = {
    "industrial-pump": { devices: ["pump-1", "pump-2"], model: "P-100", messages: { motor: ["rpm", "temperatureC"], hydraulics: ["flowLpm", "inletPressureBar"] } },
    "refrigerated-truck": { devices: ["truck-1"], model: "T-7", messages: { cargo: ["cargoTempC"], vehicle: ["speedKmh", "fuelPct"] } },
    "water-quality": { devices: ["water-1"], model: "W-3", messages: { chemistry: ["ph", "turbidityNtu"] } },
};
const quote = (value: string): string => '"' + value.replace(/"/g, '""') + '"';
const row = (data: object, user: object): string => [JSON.stringify(data), "{}", JSON.stringify(user)].map(quote).join(",");
let clock = Date.UTC(2026, 10, 6, 23, 44);
const time = (): string => new Date(clock += 1000).toISOString();
function telemetry(asset: string, device: string, type: string, sequence: number): string {
    const measurements = Object.fromEntries(kinds[asset].messages[type].map((name, index) => [name, sequence + index]));
    return row({ entity_id: "", entity_type_id: null, event_kind: "measurement", event_time: time(), payload: { value: {
        assetType: asset, deviceId: device, messageType: type, site: `site-${device}`, schemaVersion: "1.0", sequenceNumber: sequence,
        timestamp: new Date(clock).toISOString(), measurements } } }, { cloudEvents_subject: device, assetType: asset, messageType: type });
}
/** Busy device types first, the rare type only at the end of the file. */
function telemetryCsv(rounds: number): string {
    const lines = ["data,headers,user_headers"];
    for (let sequence = 0; sequence < rounds; sequence++) {
        for (const asset of ["industrial-pump", "refrigerated-truck"]) {
            for (const device of kinds[asset].devices) {
                for (const type of Object.keys(kinds[asset].messages)) { lines.push(telemetry(asset, device, type, sequence)); }
            }
        }
    }
    for (let sequence = 0; sequence < 3; sequence++) { lines.push(telemetry("water-quality", "water-1", "chemistry", sequence)); }
    return lines.join("\r\n") + "\r\n";
}
function twinCsv(): string {
    const lines = ["data,headers,user_headers"];
    for (const [asset, kind] of Object.entries(kinds)) {
        for (const device of kind.devices) {
            lines.push(row({ entity_id: "", entity_type_id: null, event_kind: "lifecycle", event_time: time(), payload: { value: { properties: {
                reported: { model: kind.model, firmware: { version: "1.2.0" } }, desired: { telemetry: { intervalSeconds: 10 } } } } } },
            { cloudEvents_subject: device, cloudEvents_deviceid: device, cloudEvents_type: "twinChangeEvents" }));
        }
        void asset;
    }
    return lines.join("\r\n") + "\r\n";
}
const csvSource = (name: string, text: string) => ({ name, records: (token: { isCancellationRequested: boolean }) => readSampleRecords(textChunks(text, 997), token, "csv") });
async function summarize(rounds = 40, perDevice = 10): Promise<DataSummary> {
    return codec.parse(codec.serialize(await summarizeObservations([csvSource("twin.csv", twinCsv()), csvSource("telemetry.csv", telemetryCsv(rounds))],
        { maxObservationsPerDevice: perDevice })));
}

suite("IoT Hub envelopes with several device types", () => {
    test("an empty entity_id falls back to the IoT Hub device ID and is reported", async () => {
        const observation = toObservation({ data: { entity_id: " ", event_kind: "measurement", payload: { value: { a: 1 } } }, user_headers: { cloudEvents_subject: "pump-1" } });
        assert.deepStrictEqual([observation.entity_id, observation.identity], ["pump-1", "iothub"]);
        assert.strictEqual(toObservation({ data: { entity_id: "", event_kind: "lifecycle", payload: { value: {} } }, user_headers: { cloudEvents_deviceid: "d" } }).entity_id, "d");
        assert.strictEqual(toObservation({ data: { entity_id: "", event_kind: "measurement", payload: { value: {} } }, headers: { IoTConnectionDeviceId: "e" } }).entity_id, "e");
        assert.strictEqual(toObservation({ data: { entity_id: "urn:x", event_kind: "measurement", payload: { value: {} } }, user_headers: { cloudEvents_subject: "other" } }).identity, undefined);
        assert.throws(() => toObservation({ data: { entity_id: "", event_kind: "measurement", payload: { value: {} } } }), /no IoT Hub device ID/);
        const summary = await summarize();
        assert.ok(summary.local.warnings.some(warning => /had an empty entity_id; their IoT Hub device ID/.test(warning)));
        assert.deepStrictEqual(summary.local.entities.map(entity => entity.id).sort(), ["pump-1", "pump-2", "truck-1", "water-1"]);
    });
    test("every device is represented, including a rare type at the end, with a per-device cap", async () => {
        const summary = await summarize(40, 10);
        assert.strictEqual(summary.overview.find(row => row.EventKind === "measurement").Entities, 4);
        assert.ok(summary.local.entities.every(entity => entity.observations <= 11));
        assert.ok(summary.local.warnings.some(warning => /beyond 10 per device, data kind and component were skipped/.test(warning)));
        assert.ok(!summary.local.files.some(file => file.truncated));
        await assert.rejects(summarizeObservations([], { maxObservationsPerDevice: 0 }), /per-device sample cap/);
    });
    test("fields with more than 10,000 distinct values are capped instead of failing", async () => {
        const lines = Array.from({ length: 10050 }, (_value, index) => JSON.stringify({ entity_id: "d", event_kind: "measurement",
            payload: { value: { reading: index, label: "x" } } }));
        const summary = await summarizeObservations([{ name: "many.jsonl", records: (token) => readSampleRecords(textChunks(lines.join("\n"), 4096), token, "jsonl") }],
            { maxObservationsPerDevice: 100000 });
        const reading = summary.fieldReport.find(row => row.Path === "reading");
        assert.deepStrictEqual([reading.DistinctValues, reading.ObservationCount, reading.MinValue, reading.MaxValue], [10000, 10050, 0, 10049]);
        assert.ok(summary.local.warnings.some(warning => /more than 10000 distinct values/.test(warning)));
    });
    test("message types are split by their label and list their own nested fields", async () => {
        const summary = await summarize();
        const telemetryRows = summary.messageShapes.filter(row => row.EventKind === "measurement");
        assert.deepStrictEqual(telemetryRows.map(row => row.MessageType).sort(), ["cargo", "chemistry", "hydraulics", "motor", "vehicle"]);
        assert.ok(telemetryRows.every(row => row.Discriminator === "messageType"));
        assert.ok(telemetryRows.find(row => row.MessageType === "motor").Paths.split("|").includes("measurements/rpm"));
        assert.ok(!telemetryRows.find(row => row.MessageType === "motor").Paths.includes("flowLpm"));
        const view = buildSummaryView(summary);
        const motor = view.messages.find(message => message.messageType === "motor");
        assert.deepStrictEqual(motor.fields.filter(name => name.startsWith("measurements/")), ["measurements/rpm", "measurements/temperatureC"]);
        assert.ok(view.fields.find(field => field.path === "measurements/rpm").messages.includes(motor.id));
        assert.ok(!view.fields.find(field => field.path === "measurements/flowLpm").messages.includes(motor.id));
        const prompt = buildDoPrompt(read("resources\\wot\\prompts\\generate.prompt.md"), summary, context);
        assert.ok(prompt.includes("| EventKind | Component | Type | Messages | Entities | Fields |") && prompt.includes("| messageType=motor |"));
    });
    test("envelope fields are classified from evidence: labels and versions describe the message, fixed text describes the device", async () => {
        const summary = await summarize();
        const classOf = (source: string, fieldPath: string) => ruleClass(summary, source, fieldPath);
        assert.strictEqual(classOf("measurement", "messageType"), "message-metadata");
        assert.strictEqual(classOf("measurement", "schemaVersion"), "message-metadata");
        assert.strictEqual(classOf("measurement", "timestamp"), "message-metadata");
        assert.strictEqual(classOf("measurement", "assetType"), "metadata");
        assert.strictEqual(classOf("measurement", "site"), "metadata");
        assert.strictEqual(classOf("measurement", "deviceId"), "identity");
        assert.strictEqual(classOf("measurement", "measurements/rpm"), "measurement");
        assert.strictEqual(classOf("reported", "model"), "metadata");
        const reply = draftDoReply(summary, context, validateModel);
        assert.ok(reply.excluded.some(item => item.path === "messageType") && reply.excluded.some(item => item.path === "schemaVersion"));
    });
    test("device types are named from a field that labels each shape", async () => {
        const summary = await summarize();
        assert.ok(summary.local.shapeLabels.every(label => label.Path === "assetType" && label.Source === "measurement"));
        assert.deepStrictEqual(deviceTypeGroups(summary).map(group => group.name).sort(), ["industrial-pump", "refrigerated-truck", "water-quality"]);
        const view = buildSummaryView(summary);
        assert.deepStrictEqual(view.deviceTypes.map(type => [type.name, type.devices, type.decided]).sort(),
            [["industrial-pump", 2, false], ["refrigerated-truck", 1, false], ["water-quality", 1, false]]);
        const reply = draftDoReply(summary, context, validateModel);
        const pump = reply.models.find(model => model.deviceType === "industrial-pump" && model.role === "main");
        assert.deepStrictEqual([pump.file, pump.thingModel.title, pump.thingModel.id], ["industrial-pump.tm.json", "Industrial pump", "urn:contoso:do:model:industrial-pump:1"]);
        assert.ok(reply.deviceTypes.find(type => type.name === "industrial-pump").evidence.includes('assetType "industrial-pump"'));
        const prompt = buildDoPrompt(read("resources\\wot\\prompts\\generate.prompt.md"), summary, context);
        assert.ok(prompt.includes("Label (field=value)") && prompt.includes("assetType=industrial-pump"));
        const shapes = summary.entityShapes.map(shape => shape.Shape);
        const groups = deviceTypeGroups(summary).map(group => ({ name: group.name, shapes: group.shapes.map(index => shapes[index]) }));
        assert.strictEqual(withDeviceTypes(summary, groups).decisions, undefined);
    });
    test("a one-off late field still counts toward a device's shape under the per-device cap", async () => {
        const update = (device: string, reported: object) => row({ entity_id: "", event_kind: "lifecycle", event_time: time(),
            payload: { value: { properties: { reported } } } }, { cloudEvents_subject: device });
        const lines = ["data,headers,user_headers"];
        for (let index = 0; index < 4; index++) { lines.push(update("quiet", { health: { uptimeSeconds: index } })); }
        lines.push(update("quiet", { simulation: { stoppedAtUtc: "2026-11-07T01:43:35Z" } }));
        for (let index = 0; index < 30; index++) { lines.push(update("busy", { health: { uptimeSeconds: index } })); }
        lines.push(update("busy", { simulation: { stoppedAtUtc: "2026-11-07T01:43:36Z" } }));
        const summary = await summarizeObservations([csvSource("twin.csv", lines.join("\r\n"))], { maxObservationsPerDevice: 10 });
        assert.strictEqual(summary.entityShapes.length, 1);
        assert.strictEqual(summary.entityShapes[0].EntityCount, 2);
        assert.ok(summary.local.warnings.some(warning => /always kept/.test(warning)));
    });
    test("values and ranges are kept per device type so device types don't mix", async () => {
        const summary = await summarize();
        const asset = summary.local.fields.find(item => item.Source === "measurement" && item.Path === "assetType");
        assert.strictEqual(asset.byShape.length, summary.entityShapes.length);
        assert.strictEqual(summary.local.fields.find(item => item.Path === "measurements/ph").byShape, undefined, "a field one layout sends needs no copy");
        const view = buildSummaryView(summary);
        const fieldOf = (fieldPath: string) => view.fields.find(item => item.source === "measurement" && item.path === fieldPath);
        assert.deepStrictEqual(fieldOf("assetType").byType.map(item => item.samples), [["industrial-pump"], ["refrigerated-truck"], ["water-quality"]]);
        assert.deepStrictEqual(fieldOf("assetType").samples.length, 3, "the totals still mix every device type");
        const water = fieldOf("sequenceNumber").byType.find(item => /water/i.test(item.deviceType));
        assert.deepStrictEqual([water.min, water.max], [0, 2]);
        assert.ok(fieldOf("sequenceNumber").max > 2);
        assert.strictEqual(fieldOf("measurements/ph").byType, undefined);
        const broken = { ...summary, local: { ...summary.local, fields: [{ ...asset, byShape: [{ shape: 99, distinct: 1, min: null, max: null, samples: [] }] }] } };
        assert.throws(() => codec.parse(JSON.stringify(broken)), /per-layout evidence/);
    });
    test("numeric arrays become valid integer or number item schemas", async () => {
        const lines = ["data,headers,user_headers"];
        for (let index = 0; index < 3; index++) {
            lines.push(row({ entity_id: "robot-1", event_kind: "measurement", event_time: time(), payload: { value: {
                cellVoltages: [3.71 + index / 100, 3.7], counts: [index, 2], flags: [true] } } }, {}));
        }
        const summary = codec.parse(codec.serialize(await summarizeObservations([csvSource("robot.csv", lines.join("\r\n"))])));
        assert.ok(summary.fieldDynamics.find(item => item.Path === "cellVoltages").ArrayItemTypes.includes("real"));
        const reply = draftDoReply(summary, context, validateModel);
        const properties = reply.models[0].thingModel.properties as { [name: string]: { items: unknown } };
        assert.deepStrictEqual(properties.cellVoltages.items, { type: "number" });
        assert.deepStrictEqual(properties.counts.items, { type: "integer" });
        assert.deepStrictEqual(properties.flags.items, { type: "boolean" });
    });
});

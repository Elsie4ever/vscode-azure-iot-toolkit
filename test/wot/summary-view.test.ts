// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { buildDoPrompt, draftDoReply, draftWithTargets, GenerationContext, validateDoReply } from "../../src/wot/core/ai/doGeneration";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { DataSummary } from "../../src/wot/core/summary/model";
import { buildSummaryView, carryDecisions, withAffordance, withClassification, withDeviceTypes, withFieldContext, withIncluded, withInstructions,
    withNullable } from "../../src/wot/core/summary/view";
import { createModelValidator } from "../../src/wot/core/validate";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const codec = createDataSummaryCodec(JSON.parse(read("resources\\wot\\data-summary.schema.json")));
const validateModel = createModelValidator(JSON.parse(read("resources\\wot\\tm-json-schema-validation.json")));
const fabric = (): DataSummary => codec.parse(read("resources\\wot\\prompts\\reference\\fabric-example.data-summary.json"));
const context: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };
const field = (view: ReturnType<typeof buildSummaryView>, source: string, fieldPath: string) => {
    const found = view.fields.find(item => item.source === source && item.path === fieldPath);
    assert.ok(found, `${source}:${fieldPath}`);
    return found;
};
const template = read("resources\\wot\\prompts\\generate.prompt.md");
/** The Fabric summary plus a second, related shape (telemetry only, one device) to group. */
function twoShapes(): DataSummary {
    const summary = fabric();
    const shape = summary.entityShapes[0];
    const kept = shape.Shape.split("|").filter(token => !token.startsWith("reported:")).join("|");
    summary.entityShapes.push({ ...shape, Shape: kept, FieldCount: kept.split("|").length, EntityCount: 1, UntypedEntityCount: 1,
        ObservationCount: 1, ExistingEntityTypeIds: [], SampleTypedEntities: [], SampleUntypedEntities: [] });
    return codec.parse(codec.serialize(summary));
}

/** The Fabric summary where the cloud also sets one reported twin field (the same path in desired properties). */
function withDesired(fieldPath: string): DataSummary {
    const summary = fabric();
    summary.fieldReport.push({ ...summary.fieldReport.find(row => row.Source === "reported" && row.Path === fieldPath), Source: "desired" });
    const shape = summary.entityShapes[0];
    const token = shape.Shape.split("|").find(item => item.startsWith(`reported:${fieldPath}:`));
    const tokens = [...shape.Shape.split("|"), token.replace(/^reported:/, "desired:")].sort();
    shape.Shape = tokens.join("|");
    shape.FieldCount = tokens.length;
    return codec.parse(codec.serialize(summary));
}

suite("WoT data summary view", () => {
    test("leaving a field out of the model and putting it back; summaries saved with tags still open", () => {
        let summary = withIncluded(fabric(), "measurement", "humidity", false);
        let view = buildSummaryView(summary);
        assert.deepStrictEqual([field(view, "measurement", "humidity").included, field(view, "measurement", "noiseLevel").included], [false, true]);
        assert.ok(!(draftDoReply(summary, context, validateModel).models.find(model => model.role === "main").thingModel.properties as object)["humidity"]);
        summary = withIncluded(summary, "measurement", "humidity", true);
        assert.strictEqual(summary.decisions, undefined, "including a field again removes the decision");
        summary = withIncluded(fabric(), "measurement", "timestamp", true);
        view = buildSummaryView(summary);
        assert.strictEqual(field(view, "measurement", "timestamp").included, true, "message metadata can be put back in the model");
        const legacy = JSON.parse(codec.serialize(fabric()));
        legacy.decisions = { version: 1, tags: ["Air"], fieldTags: [{ source: "measurement", path: "humidity", tag: "Air" }] };
        assert.strictEqual(codec.parse(JSON.stringify(legacy)).decisions, undefined, "old tags no longer affect anything");
    });
    test("models carry only the WoT context and no tag labels", () => {
        const reply = draftDoReply(fabric(), context, validateModel);
        assert.deepStrictEqual(validateDoReply(reply, fabric(), context, validateModel).errors, []);
        for (const model of reply.models) {
            assert.strictEqual(model.thingModel["@context"], "https://www.w3.org/2022/wot/td/v1.1");
            assert.ok(!JSON.stringify(model.thingModel.properties).includes("@type"));
        }
        assert.ok(!buildDoPrompt(template, fabric(), context).includes("TAGS"));
    });
    test("a twin field the device reports and the cloud sets is one writable property, shown once", () => {
        const summary = withDesired("maintenanceSchedule/intervalDays");
        const view = buildSummaryView(summary);
        const twin = field(view, "reported", "maintenanceSchedule/intervalDays");
        assert.deepStrictEqual([twin.sourceLabel, twin.writable], ["Twin", true]);
        assert.ok(!view.fields.some(item => item.source === "desired"), "the desired field is merged into the reported one");
        assert.strictEqual(field(view, "reported", "serialNumber").writable, undefined);
        const reply = draftDoReply(summary, context, validateModel);
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const schedule = (reply.models.find(model => model.role === "main").thingModel.properties as { [key: string]: { readOnly: boolean; observable?: boolean;
            properties: { [key: string]: { readOnly: boolean } } } }).maintenanceSchedule;
        assert.deepStrictEqual(Object.keys(schedule.properties).filter(key => key.startsWith("intervalDays")), ["intervalDays"]);
        assert.deepStrictEqual([schedule.readOnly, schedule.observable, schedule.properties.intervalDays.readOnly], [false, true, false]);
        const left = withIncluded(summary, "reported", "maintenanceSchedule/intervalDays", false);
        assert.deepStrictEqual(left.decisions.classifications.map(item => item.source).sort(), ["desired", "reported"], "both twin sources are left out together");
    });
    test("device types take the developer's title, description and model ID; components derive theirs", () => {
        const shape = fabric().entityShapes[0].Shape;
        assert.deepStrictEqual(buildSummaryView(fabric()).deviceTypes[0].defaultId, "urn:example:do:model:device-1:1");
        const summary = withDeviceTypes(fabric(), [{ name: "Device 1", shapes: [shape], title: "Smart thermostat", description: "Wall thermostat with air quality sensors.",
            id: "urn:contoso:models:thermostat:2" }]);
        const view = buildSummaryView(summary);
        assert.deepStrictEqual([view.deviceTypes[0].title, view.deviceTypes[0].description, view.deviceTypes[0].id],
            ["Smart thermostat", "Wall thermostat with air quality sensors.", "urn:contoso:models:thermostat:2"]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const main = reply.models.find(model => model.role === "main").thingModel;
        assert.deepStrictEqual([main.id, main.title, main.description], ["urn:contoso:models:thermostat:2", "Smart thermostat", "Wall thermostat with air quality sensors."]);
        assert.deepStrictEqual(reply.models.filter(model => model.role === "component").map(model => model.thingModel.id).sort(),
            ["urn:contoso:models:thermostat-power-module:2", "urn:contoso:models:thermostat-thermostat:2"]);
        assert.strictEqual(reply.interpretations.find(item => item.file === "device-1.tm.json" && item.pointer === "" && item.aspect === "title").origin, "developer");
        assert.ok(buildDoPrompt(template, summary, context).includes("| Device 1 | Smart thermostat | Wall thermostat with air quality sensors. |"));
        assert.throws(() => withDeviceTypes(fabric(), [{ name: "Device 1", shapes: [shape], id: "pump 2" }]), /absolute URI/);
        const two = twoShapes();
        assert.throws(() => withDeviceTypes(two, two.entityShapes.map((item, index) => ({ name: `Type ${index}`, shapes: [item.Shape], id: "urn:contoso:same:1" }))), /already used/);
        assert.deepStrictEqual(carryDecisions(fabric(), summary.decisions).summary.decisions.deviceTypes, summary.decisions.deviceTypes);
    });
    test("device types show field counts, layout differences when merged, likely merges and sampled-of-total coverage", () => {
        const summary = twoShapes();
        let view = buildSummaryView(summary);
        assert.deepStrictEqual(view.deviceTypes.map(type => [type.name, type.fields]), [["Device 1", summary.entityShapes[0].FieldCount], ["Device 2", summary.entityShapes[1].FieldCount]]);
        assert.deepStrictEqual(view.similar, [], "half the fields in common is not a likely merge");
        const almost = codec.parse(codec.serialize(summary));
        const nearlyAll = almost.entityShapes[0].Shape.split("|").slice(0, -1).join("|");
        almost.entityShapes[1] = { ...almost.entityShapes[1], Shape: nearlyAll, FieldCount: nearlyAll.split("|").length };
        assert.deepStrictEqual(buildSummaryView(almost).similar, [{ left: "Device 1", right: "Device 2", overlapPct: 98 }]);
        view = buildSummaryView(withDeviceTypes(summary, [{ name: "Thermostat", shapes: summary.entityShapes.map(shape => shape.Shape) }]));
        const [full, partial] = view.deviceTypes[0].shapes;
        assert.ok(full.extra.length > 0 && full.extra.every(item => partial.missing.includes(item)), "the larger layout's extra fields are the smaller one's missing ones");
        assert.deepStrictEqual(partial.extra, []);
        const sampled = fabric();
        sampled.local = { version: 1, origin: "samples", membershipComplete: true, files: [], warnings: [], entities: [], relatedShapes: [], fields: [],
            componentMode: "submodels", kindTotals: { measurement: 5000 } };
        const kinds = buildSummaryView(sampled).coverage.kinds;
        assert.deepStrictEqual(kinds.map(kind => kind.total), [5000, undefined]);
    });
    test("totals, rows, components and message types come from the summary", () => {
        const view = buildSummaryView(fabric());
        assert.deepStrictEqual([view.totals.devices, view.totals.typed, view.totals.untyped], [5, 2, 3]);
        assert.deepStrictEqual(view.totals.components, ["powerModule", "thermostat"]);
        assert.deepStrictEqual(view.rows.map(row => row.label), ["Main model", "powerModule component", "thermostat component"]);
        assert.strictEqual(view.fields.length, fabric().fieldReport.length);
        assert.deepStrictEqual(view.messages.map(row => row.eventKind).sort(), ["Telemetry", "Telemetry", "Telemetry", "Twin updates", "Twin updates", "Twin updates"]);
        assert.ok(view.warnings.some(warning => warning.includes("urn:example:ThermoProX200") && warning.includes("placeholder")));
        assert.deepStrictEqual(view.existingTypes, [{ id: "urn:example:ThermoProX200", devices: 2, status: "placeholder" }]);
    });
    test("fields carry component, display name, integer type, coverage and rule category", () => {
        const view = buildSummaryView(fabric());
        const fan = field(view, "measurement", "thermostat/fanSpeed");
        assert.deepStrictEqual([fan.component, fan.name, fan.type, fan.class, fan.rows], ["thermostat", "fanSpeed", "integer", "measurement", ["0|thermostat"]]);
        assert.strictEqual(fan.deviceCoveragePct, 100);
        assert.ok(fan.messageCoveragePct < 100);
        const lat = field(view, "measurement", "gpsLocation/lat");
        assert.deepStrictEqual([lat.component, lat.name, lat.rows], ["", "gpsLocation › lat", ["0|"]]);
        assert.strictEqual(field(view, "measurement", "timestamp").class, "message-metadata");
        assert.strictEqual(field(view, "reported", "customerName").ruleClass, "metadata");
    });
    test("several shapes get their own rows; shared fields appear in each", () => {
        const summary = fabric();
        const shape = summary.entityShapes[0];
        const kept = shape.Shape.split("|").filter(token => !token.startsWith("reported:")).join("|");
        summary.entityShapes.push({ ...shape, Shape: kept, FieldCount: kept.split("|").length, EntityCount: 1, UntypedEntityCount: 1,
            ObservationCount: 1, ExistingEntityTypeIds: [], SampleTypedEntities: [], SampleUntypedEntities: [] });
        const view = buildSummaryView(codec.parse(codec.serialize(summary)));
        assert.ok(view.rows.some(row => row.label === "Device 2 · Main model"));
        assert.deepStrictEqual(field(view, "measurement", "temperature").rows, ["0|", "1|"]);
        assert.deepStrictEqual(field(view, "reported", "customerName").rows, ["0|"]);
    });
    test("confirmed types are reported as confirmed and produce no warning", () => {
        const summary = fabric();
        summary.entityShapes[0].ExistingEntityTypeIds = ["urn:contoso:model:usable:1"];
        const view = buildSummaryView(summary, ["urn:contoso:model:usable:1"]);
        assert.strictEqual(view.existingTypes[0].status, "confirmed");
        assert.ok(!view.warnings.some(warning => warning.includes("urn:contoso:model:usable:1")));
    });
    test("developer categories are saved, round-trip through the codec, and reset to the rule", () => {
        let summary = withClassification(fabric(), "measurement", "timestamp", "measurement");
        summary = withClassification(summary, "reported", "customerName", "identity");
        const parsed = codec.parse(codec.serialize(summary));
        assert.deepStrictEqual(parsed.decisions, { version: 1, classifications: [
            { source: "measurement", path: "timestamp", class: "measurement" }, { source: "reported", path: "customerName", class: "identity" }] });
        const view = buildSummaryView(parsed);
        assert.deepStrictEqual([field(view, "measurement", "timestamp").class, field(view, "measurement", "timestamp").decidedClass], ["measurement", "measurement"]);
        const reset = withClassification(withClassification(parsed, "reported", "customerName", undefined), "measurement", "timestamp", "message-metadata");
        assert.strictEqual(reset.decisions, undefined);
        assert.throws(() => withClassification(parsed, "measurement", "missing", "state"), /not in this data summary/);
    });
    test("codec rejects decisions for unknown or duplicate fields", () => {
        const summary = fabric();
        summary.decisions = { version: 1, classifications: [{ source: "measurement", path: "missing", class: "state" }] };
        assert.throws(() => codec.serialize(summary), /decisions/);
        summary.decisions.classifications = [{ source: "measurement", path: "temperature", class: "state" }, { source: "measurement", path: "temperature", class: "counter" }];
        assert.throws(() => codec.serialize(summary), /decisions/);
    });
    test("deterministic drafts follow developer categories, including exclusion", () => {
        let summary = withClassification(fabric(), "measurement", "timestamp", "measurement");
        summary = withClassification(summary, "measurement", "temperature", "message-metadata");
        const reply = draftDoReply(summary, context, validateModel);
        const main = reply.models.find(model => model.role === "main").thingModel.properties as { [key: string]: unknown };
        assert.ok(main.timestamp);
        assert.ok(!main.temperature);
        const excluded = reply.excluded.find(item => item.path === "temperature");
        assert.ok(excluded && excluded.reason.includes("developer"));
        assert.strictEqual(reply.fieldClassifications.find(item => item.path === "timestamp").confidence, "high");
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
    });
    test("Copilot receives developer categories as fixed and replies that change them fail", () => {
        const summary = withClassification(fabric(), "measurement", "temperature", "diagnostic");
        const prompt = buildDoPrompt(read("resources\\wot\\prompts\\generate.prompt.md"), summary, context);
        assert.ok(prompt.includes("## DEVELOPER CLASSIFICATIONS (fixed"));
        assert.ok(prompt.includes("| measurement | temperature | diagnostic |"));
        const reply = draftDoReply(fabric(), context, validateModel);
        assert.ok(validateDoReply(reply, summary, context, validateModel).errors.includes("classifications.developer"));
        assert.ok(!buildDoPrompt(read("resources\\wot\\prompts\\generate.prompt.md"), fabric(), context).includes("## DEVELOPER CLASSIFICATIONS"));
    });
    test("device types: shapes are grouped and named, shown with overlap, and drafted as one device type", () => {
        const summary = twoShapes();
        const before = buildSummaryView(summary);
        assert.deepStrictEqual(before.deviceTypes.map(type => [type.name, type.decided, type.shapes.map(shape => shape.label)]),
            [["Device 1", false, ["S1"]], ["Device 2", false, ["S2"]]]);
        assert.ok(before.deviceTypes[1].shapes[0].related[0].label === "S1" && before.deviceTypes[1].shapes[0].related[0].overlapPct > 0);
        const grouped = withDeviceTypes(summary, [{ name: " Thermostat ", shapes: summary.entityShapes.map(shape => shape.Shape) }]);
        assert.deepStrictEqual(grouped.decisions?.deviceTypes, [{ name: "Thermostat", shapes: summary.entityShapes.map(shape => shape.Shape) }]);
        const view = buildSummaryView(codec.parse(codec.serialize(grouped)));
        assert.deepStrictEqual(view.deviceTypes.map(type => [type.name, type.decided, type.devices]), [["Thermostat", true, 6]]);
        assert.deepStrictEqual(view.rows.map(row => row.label), ["Main model", "powerModule component", "thermostat component"]);
        const reply = draftDoReply(grouped, context, validateModel);
        assert.deepStrictEqual(reply.deviceTypes.map(type => [type.name, type.shapes, type.deviceCount]), [["Thermostat", ["S1", "S2"], 6]]);
        assert.strictEqual(reply.models.find(model => model.role === "main").file, "thermostat.tm.json");
        const prompt = buildDoPrompt(template, grouped, context);
        assert.ok(prompt.includes("## DEVICE TYPES (fixed") && prompt.includes("| Thermostat | S1, S2 | 6 | powerModule, thermostat |"));
        assert.ok(validateDoReply(draftDoReply(summary, context, validateModel), grouped, context, validateModel).errors.includes("deviceTypes.developer"));
        const renamed = draftDoReply(grouped, context, validateModel);
        renamed.deviceTypes[0].name = "Other";
        assert.ok(validateDoReply(renamed, grouped, context, validateModel).errors.includes("deviceTypes.developer"));
    });
    test("device types: default single-shape names are not decisions, and invalid groupings are refused", () => {
        const summary = twoShapes();
        const [first, second] = summary.entityShapes.map(shape => shape.Shape);
        assert.strictEqual(withDeviceTypes(summary, [{ name: "Device 1", shapes: [first] }, { name: "Device 2", shapes: [second] }]).decisions, undefined);
        assert.deepStrictEqual(withDeviceTypes(summary, [{ name: "Gateway", shapes: [second] }, { name: "Device 1", shapes: [first] }]).decisions?.deviceTypes,
            [{ name: "Gateway", shapes: [second] }]);
        assert.throws(() => withDeviceTypes(summary, [{ name: "A", shapes: [first] }, { name: "a", shapes: [second] }]), /unique/);
        assert.throws(() => withDeviceTypes(summary, [{ name: "A", shapes: [first] }, { name: "B", shapes: [first] }]), /one device type only/);
        assert.throws(() => withDeviceTypes(summary, [{ name: "A", shapes: ["unknown"] }]), /existing shapes/);
        assert.throws(() => withDeviceTypes(summary, [{ name: " ", shapes: [first] }]), /1 to 100/);
        const tampered = codec.parse(codec.serialize(summary));
        tampered.decisions = { version: 1, deviceTypes: [{ name: "A", shapes: ["unknown"] }] };
        assert.throws(() => codec.serialize(tampered), /device types/);
    });
    test("field context: developer unit and meaning are applied as facts in drafts and fixed for Copilot", () => {
        const summary = withFieldContext(fabric(), "measurement", "thermostat/fanSpeed", " percent ", " Fan speed as a share of maximum. ");
        assert.deepStrictEqual(summary.decisions?.fieldContext, [{ source: "measurement", path: "thermostat/fanSpeed", unit: "percent", description: "Fan speed as a share of maximum." }]);
        const view = buildSummaryView(codec.parse(codec.serialize(summary)));
        assert.deepStrictEqual([field(view, "measurement", "thermostat/fanSpeed").unit, field(view, "measurement", "thermostat/fanSpeed").description],
            ["percent", "Fan speed as a share of maximum."]);
        const reply = draftDoReply(summary, context, validateModel);
        const component = reply.models.find(model => model.role === "component" && JSON.stringify(model.thingModel).includes("fanSpeed"));
        const fan = (component.thingModel.properties as { [key: string]: { unit?: string; description?: string } }).fanSpeed;
        assert.deepStrictEqual([fan.unit, fan.description], ["percent", "Fan speed as a share of maximum."]);
        const recorded = reply.interpretations.find(item => item.file === component.file && item.pointer === "/properties/fanSpeed" && item.aspect === "unit");
        assert.deepStrictEqual([recorded.confidence, recorded.evidence], ["high", "Provided by the developer in the device data summary."]);
        const prompt = buildDoPrompt(template, summary, context);
        assert.ok(prompt.includes("## DEVELOPER FIELD CONTEXT (fixed") && prompt.includes("| measurement | thermostat/fanSpeed | percent | Fan speed as a share of maximum. |"));
        assert.ok(validateDoReply(draftDoReply(fabric(), context, validateModel), summary, context, validateModel).errors.includes("fields.developer-context"));
        assert.strictEqual(withFieldContext(summary, "measurement", "thermostat/fanSpeed", "", "  ").decisions, undefined);
        assert.throws(() => withFieldContext(summary, "measurement", "thermostat/fanSpeed", "x".repeat(101), ""), /under 100/);
        const tampered = codec.parse(codec.serialize(summary));
        tampered.decisions.fieldContext = [{ source: "measurement", path: "thermostat/fanSpeed" }];
        assert.throws(() => codec.serialize(tampered), /decisions/);
    });
    test("previews show the exact draft property, component file or exclusion for each field", () => {
        const summary = fabric();
        const { targets } = draftWithTargets(summary, context, validateModel);
        const view = buildSummaryView(summary, [], targets);
        const fan = field(view, "measurement", "thermostat/fanSpeed").previews[0];
        assert.deepStrictEqual([fan.deviceType, fan.file, fan.pointer], ["Device 1", "device-1-thermostat.tm.json", "/properties/fanSpeed"]);
        assert.deepStrictEqual(fan.property, { type: "integer", title: "Fan Speed",
            description: "Observed telemetry field classified as measurement. Meaning requires developer review.", readOnly: true, observable: true });
        assert.ok(field(view, "measurement", "timestamp").previews[0].excluded.includes("Message envelope metadata"));
        const lat = field(view, "measurement", "gpsLocation/lat").previews[0];
        assert.deepStrictEqual([lat.file, lat.pointer], ["device-1.tm.json", "/properties/gpsLocation/properties/lat"]);
    });
    test("message types carry an example built from sampled values, linked to fields", () => {
        const view = buildSummaryView(fabric());
        const thermostat = view.messages.find(row => row.kind === "measurement" && row.component === "thermostat");
        const fan = thermostat.example.find(node => node.key === "fanSpeed");
        assert.deepStrictEqual([fan.field, fan.value], [JSON.stringify(["measurement", "thermostat/fanSpeed"]), "42"]);
        const main = view.messages.find(row => row.kind === "measurement" && row.component === "");
        assert.deepStrictEqual(main.example.find(node => node.key === "gpsLocation").children.map(node => node.key).sort(), ["floor", "lat", "lon"]);
        assert.ok(main.example.find(node => node.key === "timestamp").value.startsWith('"'));
        const twin = view.messages.find(row => row.kind === "lifecycle" && row.fields.includes("thermostat"));
        assert.ok(twin.example.find(node => node.key === "thermostat").children.some(node => node.key === "setpoint" && node.field));
        assert.ok(field(view, "measurement", "thermostat/fanSpeed").messages.includes(thermostat.id));
    });
    test("coverage reports each data kind as ok, small or missing", () => {
        const view = buildSummaryView(fabric());
        assert.deepStrictEqual(view.coverage.kinds.map(kind => [kind.kind, kind.status]), [["measurement", "ok"], ["lifecycle", "ok"]]);
        assert.strictEqual(view.coverage.canAddSamples, false);
        const twinOnly = fabric();
        twinOnly.overview = twinOnly.overview.filter(row => row.EventKind === "lifecycle").map(row => ({ ...row, Observations: 40 }));
        assert.deepStrictEqual(buildSummaryView(twinOnly).coverage.kinds.map(kind => kind.status), ["missing", "low"]);
    });
    test("instructions for Copilot are saved with the summary, shown in the view, carried over, and never contain device IDs", () => {
        const summary = withInstructions(fabric(), "  add battery properties  ");
        const parsed = codec.parse(codec.serialize(summary));
        assert.deepStrictEqual(parsed.decisions, { version: 1, instructions: "add battery properties" });
        assert.strictEqual(buildSummaryView(parsed).instructions, "add battery properties");
        assert.strictEqual(withInstructions(parsed, " ").decisions, undefined);
        assert.throws(() => withInstructions(parsed, "rename urn:azureiot:adr:x:y"), /device IDs/);
        assert.throws(() => withInstructions(parsed, "x".repeat(2001)), /2,000/);
        assert.strictEqual(carryDecisions(fabric(), parsed.decisions).summary.decisions.instructions, "add battery properties");
        const both = withClassification(parsed, "measurement", "temperature", "diagnostic");
        assert.strictEqual(both.decisions.instructions, "add battery properties");
    });
    test("decisions carry over to a re-imported summary only where fields and shapes still match", () => {
        let summary = withClassification(fabric(), "measurement", "temperature", "diagnostic");
        summary = withFieldContext(summary, "measurement", "humidity", "percent", "");
        summary = withDeviceTypes(summary, [{ name: "Thermostat", shapes: [summary.entityShapes[0].Shape] }]);
        const decisions = { ...summary.decisions, fieldContext: [...summary.decisions.fieldContext, { source: "measurement", path: "gone", unit: "volt" }] };
        const next = fabric();
        next.entityShapes[0] = { ...next.entityShapes[0], Shape: next.entityShapes[0].Shape + "|measurement:extra:number", FieldCount: next.entityShapes[0].FieldCount + 1 };
        const { summary: carried, dropped } = carryDecisions(next, decisions);
        assert.strictEqual(dropped, 2);
        assert.deepStrictEqual(carried.decisions, { version: 1, classifications: summary.decisions.classifications, fieldContext: summary.decisions.fieldContext });
    });
    test("telemetry fields can be events and can rule out null; twin fields cannot", () => {
        let summary = withAffordance(fabric(), "measurement", "humidity", "event");
        summary = withNullable(summary, "measurement", "noiseLevel", true);
        assert.throws(() => withAffordance(summary, "reported", "firmwareVersion", "event"), /Only telemetry/);
        assert.throws(() => withNullable(summary, "reported", "firmwareVersion", true), /removes the property/);
        summary = codec.parse(codec.serialize(summary));
        const view = buildSummaryView(summary);
        assert.deepStrictEqual([field(view, "measurement", "humidity").kind, field(view, "measurement", "noiseLevel").kind], ["event", "property"]);
        assert.deepStrictEqual(field(view, "measurement", "noiseLevel").nulls, { observed: 0, allowed: true, decided: true });
        assert.strictEqual(field(view, "reported", "firmwareVersion").nulls, undefined);
        assert.ok(field(view, "measurement", "humidity").deviceTypes.length === 1 && field(view, "measurement", "humidity").samplesShared);
        assert.strictEqual(withNullable(summary, "measurement", "noiseLevel", false).decisions.nullable, undefined, "the data's own answer is not stored");
        assert.deepStrictEqual(validateDoReply(draftDoReply(summary, context, validateModel), summary, context, validateModel).errors, []);
    });
    test("device types split by a type field are offered for merging with the reason", () => {
        const summary = fabric();
        const shape = summary.entityShapes[0];
        summary.entityShapes = [{ ...shape, Shape: shape.Shape + "||measurement:assetType=pump" }, { ...shape, Shape: shape.Shape + "||measurement:assetType=compressor" }];
        const view = buildSummaryView(codec.parse(codec.serialize(summary)));
        assert.strictEqual(view.deviceTypes.length, 2);
        assert.deepStrictEqual(view.deviceTypes[0].shapes[0].split, { path: "assetType", value: "pump" });
        assert.deepStrictEqual(view.similar.map(pair => [pair.overlapPct, pair.differentBy]), [[100, "assetType"]]);
    });
});

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { createDataSummaryCodec, readCsv } from "../../src/wot/core/summary/codec";
import { contractTables, summarizeObservations } from "../../src/wot/core/summary/summarize";
import { toObservation } from "../../src/wot/core/samples/observation";
import { fileTelemetrySource } from "../../src/wot/core/telemetry/source";
import { GenerationCancelled } from "../../src/wot/core/output";
import { kustoDate } from "../../src/wot/core/summary/kustoDate";

const root = path.resolve(__dirname, "../../..");
const fixtures = path.join(root, "test", "wot", "fixtures");
const codec = createDataSummaryCodec(JSON.parse(readFileSync(path.join(root, "resources", "wot", "data-summary.schema.json"), "utf8")));

suite("DO Observation data summaries", () => {
    for (const name of ["do-thermopro", "raw-iothub", "do-mixed"]) {
        test(`${name}: all five tables match the Python reference golden`, async () => {
            const summary = await summarizeObservations([fileTelemetrySource(path.join(fixtures, name + ".sample.json"))]);
            const expected = JSON.parse(readFileSync(path.join(fixtures, name + ".expected.json"), "utf8"));
            const { fieldDynamics, ...tables } = contractTables(summary);
            assert.deepStrictEqual(tables, expected);
            assert.strictEqual(fieldDynamics.length, summary.fieldReport.length);
            assert.deepStrictEqual(codec.parse(codec.serialize(summary)), summary);
        });
    }

    test("twin patches form one 22-field shape with typed evidence and two components", async () => {
        const summary = await summarizeObservations([fileTelemetrySource(path.join(fixtures, "do-thermopro.sample.json"))]);
        assert.strictEqual(summary.entityShapes.length, 1);
        assert.strictEqual(summary.entityShapes[0].FieldCount, 22);
        assert.strictEqual(summary.entityShapes[0].UntypedEntityCount, 3);
        assert.deepStrictEqual(summary.entityShapes[0].ExistingEntityTypeIds, ["urn:example:ThermoProX200"]);
        assert.deepStrictEqual(summary.components.map((row) => row.Component), ["powerModule", "thermostat"]);
        assert.ok(summary.fieldReport.every((field) => field.Source === "reported" && field.ObservationCoveragePct === 50));
        assert.ok(summary.local.warnings.some((warning) => warning.includes("Only twin data")));
        assert.strictEqual(summary.local.entities.length, 5);
        assert.strictEqual(summary.local.membershipComplete, true);
        assert.strictEqual(summary.local.componentMode, "submodels");
        assert.ok(!JSON.stringify(summary.fieldReport).includes("__t"));
    });

    test("synthetic related and conflicting shapes are shown, never merged", async () => {
        const summary = await summarizeObservations([fileTelemetrySource(path.join(fixtures, "do-mixed.sample.json"))]);
        assert.strictEqual(summary.local.entities.length, 15);
        assert.strictEqual(summary.entityShapes.length, 5);
        assert.ok(summary.local.relatedShapes.length >= 1);
        assert.ok(summary.local.warnings.some((warning) => warning.includes("type conflicts")));
        assert.ok(summary.local.warnings.some((warning) => warning.includes("fewer than 5")));
        assert.ok(summary.entityShapes.some((shape) => shape.Shape.includes("arcVoltage")));
        assert.ok(summary.entityShapes.some((shape) => shape.Shape.includes("weldCurrent:number+string")));
    });

    test("drops export columns, headers, member IRIs and dollar metadata without changing device values", () => {
        const result = toObservation({ headers: { secret: "private-header" }, user_headers: { source: "private-resource" }, data: {
            entity_id: "urn:example:device", event_kind: "lifecycle", entity_type_id: null, EventstreamColumn: "private-column",
            payload: { memberIRI: "private-member", value: { properties: { reported: { temperature: 22, $metadata: { ignored: "private-metadata" },
                component: { __t: "c", $version: 1, array: [{ $hidden: "private-hidden", value: true }] } } } } },
        } });
        const text = JSON.stringify(result);
        assert.ok(!/private-|EventstreamColumn|\$metadata|\$version|\$hidden/.test(text));
        assert.ok(text.includes('"temperature":22'));
        assert.ok(text.includes('"__t":"c"'));
        assert.strictEqual(toObservation({ headers: { cloudEvents_type: "Other" }, payload: {} }), undefined);
        assert.throws(() => toObservation({ payload: {} }), /Expected a DO/);
    });

    test("per-file caps warn and cancellation closes the source", async () => {
        let closed = false;
        const source = { name: "test.jsonl", async *records() {
            try {
                for (let index = 0; index < 10; index++) { yield { entity_id: "urn:example:device", event_kind: "measurement", payload: { value: { msg_id: index } } }; }
            } finally { closed = true; }
        } };
        const summary = await summarizeObservations([source], { maxRecordsPerFile: 3 });
        assert.ok(closed);
        assert.strictEqual(summary.overview[0].Observations, 3);
        assert.ok(summary.local.files[0].truncated);
        assert.strictEqual(summary.local.membershipComplete, false);
        assert.ok(summary.local.warnings.some((warning) => warning.includes("No device data")));
        assert.ok(summary.local.warnings.some((warning) => warning.includes("fewer than 100")));
        await assert.rejects(summarizeObservations([source], {}, { isCancellationRequested: true }), GenerationCancelled);
        await assert.rejects(summarizeObservations([source], { maxRecordsPerFile: 0 }), /per-file sample cap/);
    });

    test("Kusto datetime coercion preserves microseconds, offsets and date-only evidence", () => {
        assert.strictEqual(kustoDate("2026-11-12"), "2026-11-12T00:00:00.0000000Z");
        assert.strictEqual(kustoDate("2026-11-12T01:02:03.1234567+01:00"), "2026-11-12T00:02:03.1234560Z");
        assert.strictEqual(kustoDate("2026-11-12T01:02"), "2026-11-12T01:02:00.0000000Z");
        assert.strictEqual(kustoDate("2026-02-30"), undefined);
        assert.strictEqual(kustoDate("not-a-date"), undefined);
    });

    test("imports five-table JSON, separate CSV and Kusto REST tables without inventing full membership", () => {
        const expected = JSON.parse(readFileSync(path.join(fixtures, "do-mixed.expected.json"), "utf8"));
        const imported = codec.importTables([{ name: "summary.json", text: JSON.stringify(expected) }]);
        assert.deepStrictEqual(contractTables(imported), expected);
        assert.strictEqual(imported.local.membershipComplete, false);
        assert.deepStrictEqual(imported.local.entities, []);
        assert.ok(imported.local.relatedShapes.length >= 1);
        const csv = Object.entries(expected).map(([name, value]) => {
            const rows = value as Record<string, unknown>[];
            const headers = Object.keys(rows[0]);
            const quote = (item: unknown) => '"' + (Array.isArray(item) ? JSON.stringify(item) : item === null ? "" : String(item)).replace(/"/g, '""') + '"';
            return { name: name + ".csv", text: [headers.join(","), ...rows.map((row) => headers.map((header) => quote(row[header])).join(","))].join("\r\n") };
        });
        assert.deepStrictEqual(contractTables(codec.importTables(csv)), expected);
        const rest = { Tables: Object.entries(expected).map(([_name, value]) => {
            const rows = value as Record<string, unknown>[];
            const headers = Object.keys(rows[0]);
            return { Columns: headers.map((ColumnName) => ({ ColumnName })), Rows: rows.map((row) => headers.map((header) => row[header])) };
        }) };
        assert.deepStrictEqual(contractTables(codec.importTables([{ name: "response.json", text: JSON.stringify(rest) }])), expected);
        assert.throws(() => codec.importTables(csv.slice(0, 4)), /all five/);
        assert.throws(() => codec.importTables([csv[0], csv[0]]), /exactly once/);
        assert.throws(() => codec.importTables([{ name: "bad.csv", text: 'Source,"unclosed' }]), /Incomplete quoted/);
        assert.throws(() => codec.parse('{"secret":"customer-value",}'), (error: Error) => !error.message.includes("customer-value"));
        assert.throws(() => codec.parse(JSON.stringify({ ...expected, fieldReport: [{ ...expected.fieldReport[0], IntegerOnly: "yes" }] })), /IntegerOnly/);
    });

    test("empty component tables and CSV strings with commas, newlines and quotes round-trip", () => {
        assert.deepStrictEqual(readCsv('first,second\r\n"a,b","c""d\ne"\r\n'), [["first", "second"], ["a,b", 'c"d\ne']]);
        const expected = JSON.parse(readFileSync(path.join(fixtures, "raw-iothub.expected.json"), "utf8"));
        const exports = Object.entries(expected).map(([name, rows]) => ({ name: name + ".json", text: JSON.stringify(rows) }));
        assert.deepStrictEqual(contractTables(codec.importTables(exports)), expected);
        const forged = { ...expected, local: { membershipComplete: true, entities: [{ id: "private" }] } };
        assert.strictEqual(codec.importTables([{ name: "forged.json", text: JSON.stringify(forged) }]).local.membershipComplete, false);
        assert.throws(() => codec.parse(JSON.stringify({ ...expected,
            fieldReport: [{ ...expected.fieldReport[0], MinValue: 10, MaxValue: 1 }] })), /extrema/);
    });

    test("per-file caps are independent and invalid dates never become local format evidence", async () => {
        const source = { name: "test.jsonl", async *records() {
            for (let index = 0; index < 3; index++) {
                yield { entity_id: "urn:example:device", event_kind: "measurement",
                    payload: { value: { time: "2026-02-30T00:00:00Z", temperature: index } } };
            }
        } };
        const summary = await summarizeObservations([source, source], { maxRecordsPerFile: 2 });
        assert.strictEqual(summary.overview[0].Observations, 4);
        assert.ok(summary.local.files.every((file) => file.truncated));
        assert.ok(!summary.local.fields.find((field) => field.Path === "time").format);
    });

    test("desired and reported patches remain distinct sources, with depth-three leaves and native fallback", async () => {
        const source = { name: "patches.jsonl", async *records() {
            yield { data: { entity_id: "urn:example:device", event_kind: "lifecycle",
                payload: { value: { properties: {
                    reported: { thermostat: { __t: "c", setpoint: 22 }, nested: { deeper: { leaf: { retained: true } } } },
                    desired: { thermostat: { setpoint: 23 } },
                } } } }, headers: { private: "excluded" } };
        } };
        const summary = await summarizeObservations([source]);
        assert.deepStrictEqual(summary.fieldReport.map((row) => [row.Source, row.Path, row.ObservedType]), [
            ["desired", "thermostat/setpoint", "number"], ["reported", "nested/deeper/leaf", "object"],
            ["reported", "thermostat/setpoint", "number"],
        ]);
        assert.strictEqual(summary.entityShapes.length, 1);
        assert.strictEqual(toObservation({ headers: { "iothub-connection-device-id": "example-device" },
            payload: { temperature: 22 } }).entity_id, "example-device");
    });

    test("the seeded DO generator reproduces the committed synthetic fixture", () => {
        const generate: (seed?: number) => unknown[] = require(path.join(root, "tools", "wot", "generate-do-sample.js")).generateDoSample;
        assert.deepStrictEqual(generate(42), JSON.parse(readFileSync(path.join(fixtures, "do-mixed.sample.json"), "utf8")));
        assert.notDeepStrictEqual(generate(42), generate(43));
    });

    test("Eventhouse component telemetry and string data retain only the component header and union partial patches", async () => {
        const summary = await summarizeObservations([fileTelemetrySource(path.join(fixtures, "do-components.sample.json"))]);
        assert.deepStrictEqual(summary.fieldReport.map((row) => [row.Source, row.Path]), [
            ["measurement", "temperature"], ["measurement", "thermostat/fanSpeed"], ["measurement", "thermostat/temperature"],
            ["reported", "thermostat/fanSpeed"], ["reported", "thermostat/setpoint"],
        ]);
        assert.strictEqual(summary.entityShapes.length, 1);
        assert.strictEqual(summary.entityShapes[0].FieldCount, 5);
        assert.deepStrictEqual(summary.components.map((row) => [row.Source, row.Component, row.ObservationCount]),
            [["measurement", "thermostat", 2], ["reported", "thermostat", 2]]);
        assert.deepStrictEqual(summary.messageShapes, [
            { EventKind: "lifecycle", Component: "", MessageShape: "thermostat", Messages: 2, Entities: 1 },
            { EventKind: "measurement", Component: "thermostat", MessageShape: "temperature", Messages: 1, Entities: 1 },
            { EventKind: "measurement", Component: "thermostat", MessageShape: "fanSpeed", Messages: 1, Entities: 1 },
            { EventKind: "measurement", Component: "", MessageShape: "temperature", Messages: 1, Entities: 1 },
        ]);
        const rows = JSON.parse(readFileSync(path.join(fixtures, "do-components.sample.json"), "utf8"));
        const { fieldDynamics, ...tables } = contractTables(summary);
        assert.strictEqual(fieldDynamics.length, 5);
        assert.deepStrictEqual(tables, JSON.parse(readFileSync(path.join(fixtures, "do-components.expected.json"), "utf8")));
        assert.ok(!/private-/.test(JSON.stringify(rows.map(toObservation))));
        assert.strictEqual(toObservation({ headers: { CLOUDEVENTS_SUBJECT: "example", CloudEvents_IoTHubDtSubject: "thermostat" },
            payload: { fanSpeed: 1 } }).component, "thermostat");
        assert.throws(() => toObservation({ data: '{"private-value":' }), (error: Error) => !error.message.includes("private-value"));
        assert.throws(() => toObservation({ data: "[]" }), /DO Observation object/);
        assert.deepStrictEqual(codec.parse(codec.serialize(summary)), summary);
        const fromCsv = await summarizeObservations([fileTelemetrySource(path.join(fixtures, "do-components.sample.csv"))]);
        assert.deepStrictEqual(contractTables(fromCsv), contractTables(summary));
    });

    test("field dynamics use time-ordered per-device values, scalar transitions and exact distinct evidence", async () => {
        const source = { name: "dynamics.json", async *records() {
            for (const [device, second, count, flag] of [["a", 30, 1, false], ["b", 25, 10, true],
                ["a", 0, 0, false], ["b", 5, 10, false], ["a", 10, 2, true]] as [string, number, number, boolean][]) {
                yield { entity_id: device, event_kind: "measurement", event_time: new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString(),
                    payload: { value: { count, flag, identity: device === "a" ? "short" : "longer",
                        everywhere: "same", array: [1, 1.5, true, "x", null, {}, []], emptyArray: [],
                        datetime: new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString() } } };
            }
        } };
        const summary = await summarizeObservations([source]);
        const dynamics = (name: string) => summary.fieldDynamics.find((row) => row.Path === name);
        assert.deepStrictEqual(dynamics("count"), { Source: "measurement", Path: "count", Transitions: 3, ChangeRatePct: 66.7,
            IncreasingPct: 50, DecreasingPct: 50, MedianIntervalSec: 20, TrueRatioPct: null,
            AvgDistinctPerDevice: 2, MaxDistinctPerDevice: 3, ConstantPerDevice: false, ConstantEverywhere: false,
            MinLength: null, MaxLength: null, ArrayItemTypes: null });
        assert.strictEqual(dynamics("flag").TrueRatioPct, 40);
        assert.strictEqual(dynamics("identity").ConstantPerDevice, true);
        assert.strictEqual(dynamics("identity").ConstantEverywhere, false);
        assert.strictEqual(dynamics("identity").MinLength, 5);
        assert.strictEqual(dynamics("identity").MaxLength, 6);
        assert.strictEqual(dynamics("everywhere").ConstantEverywhere, true);
        assert.strictEqual(dynamics("everywhere").ConstantPerDevice, false);
        assert.strictEqual(dynamics("datetime").IncreasingPct, 100);
        assert.strictEqual(dynamics("datetime").MinLength, null);
        assert.strictEqual(dynamics("array").Transitions, null);
        assert.strictEqual(dynamics("array").ChangeRatePct, null);
        assert.deepStrictEqual(dynamics("array").ArrayItemTypes, ["array", "bool", "dictionary", "long", "null", "real", "string"]);
        assert.strictEqual(dynamics("emptyArray").ArrayItemTypes, null);
        assert.deepStrictEqual(contractTables(codec.importTables([{ name: "summary.json", text: JSON.stringify(summary) }])), contractTables(summary));
        const { fieldDynamics, ...five } = contractTables(summary);
        const headers = Object.keys(fieldDynamics[0]);
        const quote = (item: unknown) => '"' + (Array.isArray(item) ? JSON.stringify(item) : item === null ? "" : String(item)).replace(/"/g, '""') + '"';
        const csv = [headers.join(","), ...fieldDynamics.map((row) => headers.map((header) => quote(row[header])).join(","))].join("\r\n");
        assert.deepStrictEqual(contractTables(codec.importTables([
            { name: "summary.json", text: JSON.stringify(five) }, { name: "summary-6-fabric.csv", text: csv },
        ])), contractTables(summary));
        assert.deepStrictEqual(codec.parse(codec.serialize(summary)), summary);
    });

    test("missing timestamps, singletons, and compound-only fields never invent temporal evidence", async () => {
        const source = { name: "untimed.json", async *records() {
            for (let index = 0; index < 2; index++) {
                yield { entity_id: "example", event_kind: "measurement",
                    payload: { value: { count: index, ...(index ? {} : { singleton: true }),
                        nested: { deep: { object: { value: index } } } } } };
            }
        } };
        const summary = await summarizeObservations([source]);
        const row = summary.fieldDynamics.find((field) => field.Path === "count");
        assert.strictEqual(row.Transitions, 1);
        assert.strictEqual(row.ChangeRatePct, 100);
        assert.strictEqual(row.MedianIntervalSec, null);
        assert.strictEqual(summary.local.fields.find((field) => field.Path === "count").monotonicEntities, 0);
        assert.strictEqual(summary.fieldDynamics.find((field) => field.Path === "singleton").Transitions, 0);
        const object = summary.fieldDynamics.find((field) => field.Path === "nested/deep/object");
        assert.strictEqual(object.Transitions, null);
        assert.strictEqual(object.AvgDistinctPerDevice, 2);
    });

    test("imports sanitized Fabric summary, numbered CSV names, thousands separators and empty named exports", () => {
        const fabric = JSON.parse(readFileSync(path.join(fixtures, "bugbash-hub-2.data-summary.json"), "utf8"));
        const imported = codec.importTables([{ name: "fabric.json", text: JSON.stringify(fabric) }]);
        assert.strictEqual(imported.fieldReport.length, 45);
        assert.ok(imported.fieldReport.some((row) => row.Path === "thermostat/fanSpeed"));
        assert.ok(!imported.local.fields.length);
        assert.strictEqual(imported.local.membershipComplete, false);
        const tables = contractTables(imported);
        const csv = Object.entries(tables).map(([_name, value], index) => {
            const rows = value as Record<string, unknown>[];
            const headers = Object.keys(rows[0]);
            const quote = (item: unknown) => '"' + (Array.isArray(item) ? JSON.stringify(item) :
                typeof item === "number" && Number.isInteger(item) ? item.toLocaleString("en-US") : item === null ? "" : String(item)).replace(/"/g, '""') + '"';
            return { name: `summary-${index + 1}-fabric.csv`,
                text: [headers.join(","), ...rows.map((row) => headers.map((header) => quote(row[header])).join(","))].join("\r\n") };
        });
        assert.deepStrictEqual(contractTables(codec.importTables(csv)), tables);
        assert.ok(csv[0].text.includes('"6,740"'));
        const empty = Array.from({ length: 6 }, (_, index) => ({ name: `summary-${index + 1}-empty.csv`, text: "" }));
        const emptySummary = codec.importTables(empty);
        assert.deepStrictEqual(emptySummary.messageShapes, []);
        assert.deepStrictEqual(emptySummary.fieldDynamics, []);
        assert.throws(() => codec.importTables(empty.slice(0, 4)), /all five/);
        assert.throws(() => codec.importTables([{ name: "unknown.csv", text: "" }]), /recognized table filename/);
        assert.deepStrictEqual(codec.importTables(empty.slice(0, 5)).fieldDynamics, undefined);
    });

    const records = (items: { id: string; kind?: string; value: unknown }[]) => ({ name: "test.jsonl", async *records() {
        for (const [index, item] of items.entries()) {
            yield { entity_id: item.id, event_kind: item.kind || "measurement", event_time: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
                payload: { value: item.value } };
        }
    } });

    test("twin null is a removal, telemetry null is a value; neither splits layouts or widens integers", async () => {
        const summary = await summarizeObservations([records([
            { id: "a", value: { level: 1 } }, { id: "a", value: { level: null } }, { id: "b", value: { level: 2 } },
            { id: "a", kind: "lifecycle", value: { properties: { reported: { mode: "eco", old: null } } } },
            { id: "a", kind: "lifecycle", value: { properties: { reported: { mode: null } } } },
            { id: "b", kind: "lifecycle", value: { properties: { reported: { mode: "on" } } } },
        ])]);
        const level = summary.fieldReport.find((row) => row.Path === "level");
        assert.deepStrictEqual([level.ObservedType, level.IntegerOnly], ["null | number", true]);
        assert.strictEqual(summary.fieldReport.find((row) => row.Path === "mode").ObservedType, "string");
        assert.ok(!summary.fieldReport.some((row) => row.Path === "old"));
        assert.strictEqual(summary.local.fields.find((row) => row.Path === "mode").removals, 1);
        assert.ok(summary.local.warnings.some((warning) => warning.includes("1 twin property was only seen being removed")));
        assert.strictEqual(summary.entityShapes.length, 1, "devices a and b send the same fields");
        assert.deepStrictEqual(codec.parse(codec.serialize(summary)), summary);
    });

    test("devices with the same fields but different assetType values are separate layouts", async () => {
        const summary = await summarizeObservations([records([
            { id: "p1", value: { assetType: "pump", flow: 1 } }, { id: "p2", value: { assetType: "pump", flow: 2 } },
            { id: "c1", value: { assetType: "compressor", flow: 3 } },
            { id: "m1", value: { assetType: "meter", reading: 4 } },
        ])]);
        assert.strictEqual(summary.entityShapes.length, 3);
        const labels = new Map(summary.local.shapeLabels.map((label) => [label.Shape, label.Value]));
        assert.deepStrictEqual(summary.entityShapes.map((shape) => labels.get(shape.Shape)).sort(), ["compressor", "meter", "pump"]);
        assert.ok(summary.entityShapes.find((shape) => labels.get(shape.Shape) === "pump").Shape.endsWith("||measurement:assetType=pump"));
        assert.ok(!summary.entityShapes.find((shape) => labels.get(shape.Shape) === "meter").Shape.includes("||"), "only layouts that mix values are split");
        assert.ok(summary.local.warnings.some((warning) => warning.includes("different assetType values")));
        assert.deepStrictEqual(codec.parse(codec.serialize(summary)), summary);
    });
});

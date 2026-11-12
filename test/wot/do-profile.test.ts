// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { createDoProfileCodec, readCsv } from "../../src/wot/core/profile/doImport";
import { contractTables, profileObservations } from "../../src/wot/core/profile/doProfile";
import { toObservation } from "../../src/wot/core/samples/observation";
import { fileTelemetrySource } from "../../src/wot/core/telemetry/source";
import { GenerationCancelled } from "../../src/wot/core/output";
import { kustoDate } from "../../src/wot/core/profile/kustoDate";

const root = path.resolve(__dirname, "../../..");
const fixtures = path.join(root, "test", "wot", "fixtures");
const codec = createDoProfileCodec(JSON.parse(readFileSync(path.join(root, "resources", "wot", "do-profile.schema.json"), "utf8")));

suite("DO Observation profiles", () => {
    for (const name of ["do-thermopro", "raw-iothub", "do-mixed"]) {
        test(`${name}: all four tables match the Python reference golden`, async () => {
            const profile = await profileObservations([fileTelemetrySource(path.join(fixtures, name + ".sample.json"))]);
            const expected = JSON.parse(readFileSync(path.join(fixtures, name + ".expected.json"), "utf8"));
            assert.deepStrictEqual(contractTables(profile), expected);
            assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
        });
    }

    test("twin patches form one 22-field shape with typed evidence and two components", async () => {
        const profile = await profileObservations([fileTelemetrySource(path.join(fixtures, "do-thermopro.sample.json"))]);
        assert.strictEqual(profile.entityShapes.length, 1);
        assert.strictEqual(profile.entityShapes[0].FieldCount, 22);
        assert.strictEqual(profile.entityShapes[0].UntypedEntityCount, 3);
        assert.deepStrictEqual(profile.entityShapes[0].ExistingEntityTypeIds, ["urn:example:ThermoProX200"]);
        assert.deepStrictEqual(profile.components.map((row) => row.Component), ["powerModule", "thermostat"]);
        assert.ok(profile.fieldReport.every((field) => field.Source === "reported" && field.ObservationCoveragePct === 50));
        assert.ok(profile.local.warnings.some((warning) => warning.includes("Only twin data")));
        assert.strictEqual(profile.local.entities.length, 5);
        assert.strictEqual(profile.local.membershipComplete, true);
        assert.strictEqual(profile.local.componentMode, "nested");
        assert.ok(!JSON.stringify(profile.fieldReport).includes("__t"));
    });

    test("synthetic related and conflicting shapes are shown, never merged", async () => {
        const profile = await profileObservations([fileTelemetrySource(path.join(fixtures, "do-mixed.sample.json"))]);
        assert.strictEqual(profile.local.entities.length, 15);
        assert.strictEqual(profile.entityShapes.length, 5);
        assert.ok(profile.local.relatedShapes.length >= 1);
        assert.ok(profile.local.warnings.some((warning) => warning.includes("type conflicts")));
        assert.ok(profile.local.warnings.some((warning) => warning.includes("fewer than 5")));
        assert.ok(profile.entityShapes.some((shape) => shape.Shape.includes("arcVoltage")));
        assert.ok(profile.entityShapes.some((shape) => shape.Shape.includes("weldCurrent:number+string")));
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
        const profile = await profileObservations([source], { maxRecordsPerFile: 3 });
        assert.ok(closed);
        assert.strictEqual(profile.overview[0].Observations, 3);
        assert.ok(profile.local.files[0].truncated);
        assert.strictEqual(profile.local.membershipComplete, false);
        assert.ok(profile.local.warnings.some((warning) => warning.includes("No device data")));
        assert.ok(profile.local.warnings.some((warning) => warning.includes("fewer than 100")));
        await assert.rejects(profileObservations([source], {}, { isCancellationRequested: true }), GenerationCancelled);
        await assert.rejects(profileObservations([source], { maxRecordsPerFile: 0 }), /per-file sample cap/);
    });

    test("Kusto datetime coercion preserves microseconds, offsets and date-only evidence", () => {
        assert.strictEqual(kustoDate("2026-11-12"), "2026-11-12T00:00:00.0000000Z");
        assert.strictEqual(kustoDate("2026-11-12T01:02:03.1234567+01:00"), "2026-11-12T00:02:03.1234560Z");
        assert.strictEqual(kustoDate("2026-11-12T01:02"), "2026-11-12T01:02:00.0000000Z");
        assert.strictEqual(kustoDate("2026-02-30"), undefined);
        assert.strictEqual(kustoDate("not-a-date"), undefined);
    });

    test("imports four-table JSON, separate CSV and Kusto REST tables without inventing full membership", () => {
        const expected = JSON.parse(readFileSync(path.join(fixtures, "do-mixed.expected.json"), "utf8"));
        const imported = codec.importTables([{ name: "profile.json", text: JSON.stringify(expected) }]);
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
        assert.throws(() => codec.importTables(csv.slice(0, 3)), /all four/);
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
        const profile = await profileObservations([source, source], { maxRecordsPerFile: 2 });
        assert.strictEqual(profile.overview[0].Observations, 4);
        assert.ok(profile.local.files.every((file) => file.truncated));
        assert.ok(!profile.local.fields.find((field) => field.Path === "time").format);
    });

    test("desired and reported patches remain distinct sources, with depth-three leaves and native fallback", async () => {
        const source = { name: "patches.jsonl", async *records() {
            yield { data: { entity_id: "urn:example:device", event_kind: "lifecycle",
                payload: { value: { properties: {
                    reported: { thermostat: { __t: "c", setpoint: 22 }, nested: { deeper: { leaf: { retained: true } } } },
                    desired: { thermostat: { setpoint: 23 } },
                } } } }, headers: { private: "excluded" } };
        } };
        const profile = await profileObservations([source]);
        assert.deepStrictEqual(profile.fieldReport.map((row) => [row.Source, row.Path, row.ObservedType]), [
            ["desired", "thermostat/setpoint", "number"], ["reported", "nested/deeper/leaf", "object"],
            ["reported", "thermostat/setpoint", "number"],
        ]);
        assert.strictEqual(profile.entityShapes.length, 1);
        assert.strictEqual(toObservation({ headers: { "iothub-connection-device-id": "example-device" },
            payload: { temperature: 22 } }).entity_id, "example-device");
    });

    test("the seeded DO generator reproduces the committed synthetic fixture", () => {
        const generate: (seed?: number) => unknown[] = require(path.join(root, "tools", "wot", "generate-do-sample.js")).generateDoSample;
        assert.deepStrictEqual(generate(42), JSON.parse(readFileSync(path.join(fixtures, "do-mixed.sample.json"), "utf8")));
        assert.notDeepStrictEqual(generate(42), generate(43));
    });
});

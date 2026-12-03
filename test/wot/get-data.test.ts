// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { coverageChecks } from "../../src/wot/core/summary/checks";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { withExactRanges } from "../../src/wot/core/summary/exact";
import { DataSummary } from "../../src/wot/core/summary/model";
import { exportQuery, numericFieldPaths, statisticsQuery, tableExpression } from "../../src/wot/core/summary/queries";
import { summarizeObservations } from "../../src/wot/core/summary/summarize";
import { buildSummaryView } from "../../src/wot/core/summary/view";
import { describeKinds, isStatisticsRows, recordsFromText, rowKinds } from "../../src/wot/core/telemetry/paste";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const codec = createDataSummaryCodec(JSON.parse(read("resources/wot/data-summary.schema.json")));
const template = read("resources/wot/queries/sample-export.kql");

/** Pumps send telemetry and twin updates; the meter sends only telemetry, over less than a day. */
async function sample(): Promise<DataSummary> {
    const records: object[] = [];
    let clock = Date.UTC(2026, 10, 6, 10);
    const time = (): string => new Date(clock += 60000).toISOString();
    for (let index = 0; index < 8; index++) {
        for (const device of ["pump-1", "pump-2"]) {
            records.push({ data: { entity_id: device, event_kind: "measurement", event_time: time(),
                payload: { value: { assetType: "pump", measurements: { flowLpm: 150 + index, pressureBar: 2 + index / 10 } } } } });
        }
        records.push({ data: { entity_id: "meter-1", event_kind: "measurement", event_time: time(),
            payload: { value: { assetType: "meter", measurements: { powerKw: 40 + index } } } } });
    }
    for (const device of ["pump-1", "pump-2"]) {
        records.push({ data: { entity_id: device, event_kind: "lifecycle", event_time: time(), payload: { value: { properties: { reported: { firmware: "1.0" } } } } } });
    }
    records.push({ data: { entity_id: "valve-1", event_kind: "measurement", event_time: time(), payload: { value: { assetType: "valve", measurements: { flowLpm: 3 } } } } });
    const summary = await summarizeObservations([{ name: "sample.jsonl", async *records() { yield* records; } }]);
    summary.local.sources = ["file:///sample.jsonl"];
    return codec.parse(codec.serialize(summary));
}

suite("Getting device data", () => {
    test("the export query uses the developer's tables, window, device limit and optional device list", () => {
        const both = exportQuery(template, { tables: { telemetry: "TelemetryRaw", twin: "PropertiesRaw" }, days: 14, devices: 50 });
        assert.ok(both.includes("    union isfuzzy=true ['TelemetryRaw'], ['PropertiesRaw']\n"));
        assert.ok(both.includes("let AnalysisWindow = 14d;") && both.includes("let MaxEntities = 50;"));
        assert.ok(both.includes("// 1. Reads TelemetryRaw and PropertiesRaw (set in VS Code).") && !both.includes("Replace YourDOObservationTable"));
        assert.ok(!both.includes("\r"));
        const placeholder = exportQuery(template);
        assert.ok(placeholder.includes("    YourDOObservationTable\n") && placeholder.includes("let AnalysisWindow = 7d;"));
        const twin = exportQuery(template, { tables: { twin: "PropertiesRaw" }, deviceIds: ["meter-1", "say \"hi\""] });
        assert.ok(twin.includes("    ['PropertiesRaw']\n"));
        assert.ok(twin.includes("let SelectedEntities = dynamic([\"meter-1\",\"say \\\"hi\\\"\"]); // only these devices"));
        assert.throws(() => exportQuery(template, { tables: { telemetry: "x'; drop" } }), /Table names/);
        assert.throws(() => exportQuery(template, { days: 0 }), /Look back/);
        assert.strictEqual(tableExpression({ telemetry: "A", twin: "A" }), "['A']");
    });

    test("the statistics query lists the summary's numeric fields, with components and twin sources", async () => {
        const summary = await sample();
        summary.fieldReport.push({ ...summary.fieldReport[0], Source: "measurement", Path: "thermostat/temperature", ObservedType: "number" });
        summary.components.push({ Source: "measurement", Component: "thermostat", EntityCount: 1, ObservationCount: 1 });
        const paths = numericFieldPaths(summary);
        assert.deepStrictEqual(paths.find((entry) => entry[2] === "measurements/flowLpm"), ["measurement", "", "measurements/flowLpm", "measurements", "flowLpm"]);
        assert.deepStrictEqual(paths.find((entry) => entry[2] === "thermostat/temperature"), ["measurement", "thermostat", "thermostat/temperature", "temperature"]);
        assert.ok(!paths.some((entry) => entry[2] === "assetType"));
        const query = statisticsQuery(summary, { tables: { telemetry: "TelemetryRaw", twin: "PropertiesRaw" }, days: 30, name: "pump hub" });
        assert.ok(query.includes("let AnalysisWindow = 30d;") && query.includes("union isfuzzy=true ['TelemetryRaw'], ['PropertiesRaw']"));
        assert.ok(query.includes("| summarize Min = min(Number), Max = max(Number), Count = count() by EntityId, Source, Path"));
        assert.ok(query.startsWith("// Exact ranges for pump hub:") && !/pump-1|meter-1/.test(query), "no device names in the query");
        assert.throws(() => statisticsQuery({ ...summary, fieldReport: summary.fieldReport.filter((row) => row.ObservedType !== "number") }), /no numeric fields/);
    });

    test("pasted grid rows, CSV, JSON and JSON Lines become records", async () => {
        const data = JSON.stringify({ entity_id: "", event_kind: "lifecycle", payload: { value: { properties: { reported: { a: 1 } } } } });
        const grid = `data\theaders\tuser_headers\r\n${data}\t{}\t{"cloudEvents_subject":"pump-1"}\r\n`;
        const records = await recordsFromText(grid);
        assert.deepStrictEqual(rowKinds(records), { rows: 1, telemetry: 0, twin: 1, other: 0 });
        assert.strictEqual(describeKinds(rowKinds(records)), "1 row · twin updates");
        const quoted = await recordsFromText(`data\tuser_headers\n"${data.replace(/"/g, "\"\"")}"\t{"cloudEvents_subject":"pump-1"}`);
        assert.strictEqual(rowKinds(quoted).twin, 1);
        assert.strictEqual((await recordsFromText(`a,b\n1,"x,y"\n`)).length, 1);
        assert.strictEqual((await recordsFromText(`[${data}, ${data}]`)).length, 2);
        assert.strictEqual((await recordsFromText(`${data}\n${data}\n`)).length, 2);
        await assert.rejects(recordsFromText("  "), /empty/);
        await assert.rejects(recordsFromText("a\tb\n1\t2\t3"), /more cells/);
        assert.ok(isStatisticsRows(await recordsFromText("EntityId\tSource\tPath\tMin\tMax\tCount\npump-1\tmeasurement\tmeasurements/flowLpm\t1\t2\t3")));
        assert.ok(!isStatisticsRows(records));
    });

    test("exact ranges combine devices per field and per field layout, and ignore rows that do not match", async () => {
        const summary = await sample();
        const rows = [
            { EntityId: "pump-1", Source: "measurement", Path: "measurements/flowLpm", Min: "120", Max: "1,190.5", Count: "400" },
            { EntityId: "pump-2", Source: "measurement", Path: "measurements/flowLpm", Min: 100, Max: 160, Count: 300 },
            { EntityId: "valve-1", Source: "measurement", Path: "measurements/flowLpm", Min: 0, Max: 9, Count: 20 },
            { EntityId: "unknown", Source: "measurement", Path: "measurements/flowLpm", Min: 0, Max: 1, Count: 1 },
            { EntityId: "pump-1", Source: "measurement", Path: "missing", Min: 0, Max: 1, Count: 1 },
            { EntityId: "pump-1", Source: "measurement", Path: "measurements/pressureBar", Min: 5, Max: 1, Count: 1 },
        ];
        const result = withExactRanges(summary, rows);
        assert.deepStrictEqual([result.fields, result.devices, result.ignored], [1, 3, 3]);
        const flow = result.summary.local.exactRanges[0];
        assert.deepStrictEqual([flow.Min, flow.Max, flow.Count, flow.byShape.length], [0, 1190.5, 720, 2]);
        const parsed = codec.parse(codec.serialize(result.summary));
        const view = buildSummaryView(parsed);
        const field = view.fields.find((item) => item.path === "measurements/flowLpm");
        assert.deepStrictEqual(field.exact, { min: 0, max: 1190.5, count: 720 });
        assert.deepStrictEqual(field.byType.map((item) => [item.exactMin, item.exactMax]), [[100, 1190.5], [0, 9]]);
        assert.throws(() => withExactRanges(summary, rows.slice(3)), /None of the rows match/);
        const broken = { ...parsed, local: { ...parsed.local, exactRanges: [{ ...flow, Path: "nope" }] } };
        assert.throws(() => codec.parse(JSON.stringify(broken)), /exact ranges/);
    });

    test("coverage checks name what is missing, why it matters, and the fix", async () => {
        const summary = await sample();
        const checks = coverageChecks(summary);
        const twin = checks.find((check) => check.id === "twin");
        assert.strictEqual(twin.level, "warn");
        assert.ok(twin.facts.startsWith("2 of 4 devices") && /meter-1, valve-1\) sent no twin data/.test(twin.detail));
        assert.deepStrictEqual(twin.action, { type: "copyTwinQuery", label: "Copy twin query for these devices", devices: ["meter-1", "valve-1"] });
        const ranges = checks.find((check) => check.id === "ranges");
        assert.deepStrictEqual([ranges.level, ranges.title, ranges.facts, ranges.action.type], ["warn", "Time span", "1 hour (Nov 6 – Nov 6)", "exactRanges"]);
        const few = checks.find((check) => check.id === "few");
        assert.ok(few.detail.startsWith("valve-1 sent fewer than 5 messages") && few.action.type === "addSamples");
        assert.strictEqual(checks.find((check) => check.id === "telemetry").level, "warn", "fewer than 100 messages");
        const exact = withExactRanges(summary, [{ EntityId: "pump-1", Source: "measurement", Path: "measurements/flowLpm", Min: 1, Max: 2, Count: 3 }]).summary;
        const after = coverageChecks(exact).find((check) => check.id === "ranges");
        assert.deepStrictEqual([after.level, after.facts, after.action.label], ["ok", "from all data · 1 numeric field", "Update exact ranges…"]);
        const noTwin = coverageChecks({ ...summary, overview: summary.overview.filter((row) => row.EventKind !== "lifecycle") }).find((check) => check.id === "twin");
        assert.deepStrictEqual([noTwin.facts, noTwin.action], ["none in this summary", { type: "copyTwinQuery", label: "Copy twin query", devices: [] }]);
        assert.ok(buildSummaryView(summary).checks.length >= 4);
    });
});

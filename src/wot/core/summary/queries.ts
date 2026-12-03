// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// KQL the developer runs in Fabric: the balanced sample export (from the bundled template, filled in with their tables)
// and the statistics query that measures exact ranges of the summary's numeric fields over all data in the window.

import { DataSummary } from "./model";

/** Eventhouse tables holding DO Observations: telemetry and, optionally, twin change events. */
export interface ExportTables { telemetry?: string; twin?: string; }
export interface ExportOptions { tables?: ExportTables; days?: number; devices?: number; deviceIds?: string[]; }

export const defaultExportDays = 7;
export const defaultExportDevices = 200;
const tableName = /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
const placeholder = "YourDOObservationTable";

/** Why a table name cannot be used, or undefined when it is fine (empty names are allowed and mean "not set"). */
export function tableProblem(name: string | undefined): string | undefined {
    if (!name || !name.trim()) { return undefined; }
    return tableName.test(name.trim()) ? undefined : "Table names start with a letter or _ and use letters, digits, _, . or -.";
}

function tableNames(tables: ExportTables = {}): string[] {
    const names = [tables.telemetry, tables.twin].map((name) => (name || "").trim()).filter(Boolean);
    for (const name of names) { if (tableProblem(name)) { throw new Error(tableProblem(name)); } }
    return [...new Set(names)];
}

/** The table expression: one table, a union of both, or the placeholder the developer replaces by hand. */
export function tableExpression(tables?: ExportTables): string {
    const names = tableNames(tables).map((name) => `['${name}']`);
    return !names.length ? placeholder : names.length === 1 ? names[0] : `union isfuzzy=true ${names.join(", ")}`;
}

function count(value: number | undefined, fallback: number, max: number, label: string): number {
    const result = value ?? fallback;
    if (!Number.isInteger(result) || result < 1 || result > max) { throw new Error(`${label} must be a whole number from 1 to ${max}.`); }
    return result;
}

/** Fills the bundled export query template with the developer's tables, window, device limit and optional device list. */
export function exportQuery(template: string, options: ExportOptions = {}): string {
    const days = count(options.days, defaultExportDays, 365, "Look back days");
    const devices = count(options.devices, defaultExportDevices, 10000, "The device limit");
    const names = tableNames(options.tables);
    let query = template.replace(/\r\n/g, "\n");
    const replace = (pattern: RegExp, value: string): void => {
        if (!pattern.test(query)) { throw new Error("The export query template has changed; reinstall the extension."); }
        query = query.replace(pattern, value);
    };
    replace(/^(\s*)YourDOObservationTable\s*$/m, `$1${tableExpression(options.tables)}`);
    replace(/let AnalysisWindow = \d+d;/, `let AnalysisWindow = ${days}d;`);
    replace(/let MaxEntities = \d+;/, `let MaxEntities = ${devices};`);
    if (names.length) {
        replace(/^\/\/ 1\. Replace YourDOObservationTable[^\n]*\n(?:\/\/ {2,}[^\n]*\n)*/m, `// 1. Reads ${names.join(" and ")} (set in VS Code).\n`);
    }
    if (options.deviceIds?.length) {
        const ids = options.deviceIds.map((id) => id.trim()).filter(Boolean);
        if (ids.length > 1000 || ids.some((id) => id.length > 256 || [...id].some((character) => character.charCodeAt(0) < 32))) {
            throw new Error("Use at most 1,000 device IDs of up to 256 characters.");
        }
        replace(/let SelectedEntities = Observations \| distinct EntityId \| take MaxEntities;/,
            `let SelectedEntities = dynamic(${JSON.stringify(ids)}); // only these devices`);
    }
    return query;
}

/** Numeric fields of the summary as [source, component, path, ...segments below the component]. */
export function numericFieldPaths(summary: DataSummary): string[][] {
    const telemetryComponents = new Set(summary.components.filter((row) => row.Source === "measurement").map((row) => row.Component));
    return summary.fieldReport.filter((row) => row.ObservedType.split(/\s*\|\s*/).includes("number")).slice(0, 2000).map((row) => {
        const segments = row.Path.split("/");
        const component = row.Source === "measurement" && segments.length > 1 && telemetryComponents.has(segments[0]) ? segments[0] : "";
        return [row.Source, component, row.Path, ...(component ? segments.slice(1) : segments)];
    }).filter((entry) => entry.length >= 4 && entry.length <= 6);
}

/**
 * Measures the summary's numeric fields over all data in the window: smallest and largest value and count per device
 * and field. Device identity follows the export query (entity_id, else the IoT Hub device ID).
 */
export function statisticsQuery(summary: DataSummary, options: { tables?: ExportTables; days?: number; name?: string } = {}): string {
    const days = count(options.days, defaultExportDays, 365, "Look back days");
    const paths = numericFieldPaths(summary);
    if (!paths.length) { throw new Error("This summary has no numeric fields to measure."); }
    const label = (options.name || "device data summary").replace(/[^\w .-]/g, "");
    return [
        `// Exact ranges for ${label}: smallest and largest value and count per device and numeric field (${paths.length} fields),`,
        "// over all data in the window, not just the sample.",
        "// Run it in your Eventhouse, export the result as CSV, then use Import exact ranges in the Device Data Summary editor",
        "// (or drop the file on it).",
        `let AnalysisWindow = ${days}d;`,
        `let Paths = dynamic(${JSON.stringify(paths)});`,
        tableExpression(options.tables),
        "| extend Body = todynamic(data), Headers = column_ifexists(\"headers\", dynamic(null)), UserHeaders = column_ifexists(\"user_headers\", dynamic(null))",
        "| extend Component = tostring(UserHeaders.cloudEvents_iothubdtsubject)",
        "| extend DeviceId = case(",
        "    isnotempty(tostring(UserHeaders.cloudEvents_subject)), tostring(UserHeaders.cloudEvents_subject),",
        "    isnotempty(tostring(UserHeaders.cloudEvents_deviceid)), tostring(UserHeaders.cloudEvents_deviceid),",
        "    tostring(Headers.IoTConnectionDeviceId))",
        "| extend ObservationBatch = iff(gettype(Body) == \"array\", Body, pack_array(Body))",
        "| mv-expand Observation = ObservationBatch",
        "| extend EntityId = iff(isnotempty(tostring(Observation.entity_id)), tostring(Observation.entity_id), DeviceId),",
        "    EventKind = tostring(Observation.event_kind), EventTime = todatetime(Observation.event_time), Value = Observation.payload.value",
        "| where isnotempty(EntityId) and EventTime > ago(AnalysisWindow)",
        "| mv-apply P = Paths to typeof(dynamic) on (",
        "    where (EventKind == \"lifecycle\") == (tostring(P[0]) != \"measurement\")",
        "    | where tostring(P[0]) != \"measurement\" or tostring(P[1]) == Component",
        "    | extend Root = case(tostring(P[0]) == \"reported\", Value.properties.reported, tostring(P[0]) == \"desired\", Value.properties.desired, Value)",
        "    | extend Leaf = case(array_length(P) == 4, Root[tostring(P[3])], array_length(P) == 5, Root[tostring(P[3])][tostring(P[4])],",
        "        Root[tostring(P[3])][tostring(P[4])][tostring(P[5])])",
        "    | where gettype(Leaf) in (\"int\", \"long\", \"real\", \"decimal\")",
        "    | project Source = tostring(P[0]), Path = tostring(P[2]), Number = todouble(Leaf))",
        "| summarize Min = min(Number), Max = max(Number), Count = count() by EntityId, Source, Path",
        "",
    ].join("\n");
}

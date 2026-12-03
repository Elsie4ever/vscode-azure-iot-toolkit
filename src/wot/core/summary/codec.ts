// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import Ajv, { AnySchema, ValidateFunction } from "ajv";
import { isObject, JsonObject } from "../detect";
import { DataSummary, DoTables } from "./model";
import { shapeTokens } from "./shape";
import { relatedShapes } from "./summarize";
import { isAbsoluteModelId } from "../validate";

const columns: { [K in keyof DoTables]: string[] } = {
    overview: ["EventKind", "Observations", "Entities", "TypedEntities", "UntypedEntities", "EntityTypeIds"],
    fieldReport: ["Source", "Path", "ObservedType", "IntegerOnly", "EntityCount", "EntityCoveragePct", "ObservationCount",
        "ObservationCoveragePct", "DistinctValues", "MinValue", "MaxValue", "SampleValues"],
    entityShapes: ["Shape", "EntityCount", "UntypedEntityCount", "ObservationCount", "ExistingEntityTypeIds",
        "SampleUntypedEntities", "SampleTypedEntities", "FieldCount"],
    components: ["Source", "Component", "EntityCount", "ObservationCount"],
    messageShapes: ["EventKind", "Component", "MessageShape", "Messages", "Entities"],
    fieldDynamics: ["Source", "Path", "Transitions", "ChangeRatePct", "IncreasingPct", "DecreasingPct", "MedianIntervalSec",
        "TrueRatioPct", "AvgDistinctPerDevice", "MaxDistinctPerDevice", "ConstantPerDevice", "ConstantEverywhere", "MinLength", "MaxLength", "ArrayItemTypes"],
};
const tableNames = Object.keys(columns) as (keyof DoTables)[];
const requiredTables = tableNames.filter((key) => key !== "fieldDynamics");
const arrays = new Set(["EntityTypeIds", "SampleValues", "ExistingEntityTypeIds", "SampleUntypedEntities", "SampleTypedEntities", "ArrayItemTypes"]);
const strings = new Set(["EventKind", "Source", "Path", "ObservedType", "Shape", "Component", "MessageShape"]);
const booleans = new Set(["IntegerOnly", "ConstantPerDevice", "ConstantEverywhere"]);
const nullable = new Set(["MinValue", "MaxValue", "Transitions", "ChangeRatePct", "IncreasingPct", "DecreasingPct",
    "MedianIntervalSec", "TrueRatioPct", "MinLength", "MaxLength", "ArrayItemTypes"]);

function namedTable(name: string): keyof DoTables | undefined {
    const index = /^summary-([1-6])(?:-|\.csv$)/i.exec(name.split(/[\\/]/).pop());
    return index ? tableNames[Number(index[1]) - 1] : tableNames.find((key) => name.toLowerCase().includes(key.toLowerCase()));
}

function json(text: string): unknown {
    try { return JSON.parse(text.replace(/^\uFEFF/, "")); }
    catch (error) {
        if (!(error instanceof SyntaxError)) { throw error; }
        throw new Error("Invalid device data summary JSON; parser details are omitted to protect sampled values.");
    }
}

export function readCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = []; let cell = ""; let quoted = false; let closed = false;
    text = text.replace(/^\uFEFF/, "");
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') { cell += '"'; index++; }
            else if (character === '"') { quoted = false; closed = true; }
            else { cell += character; }
        } else if (character === ",") { row.push(cell); cell = ""; closed = false; }
        else if (character === "\n" || character === "\r") {
            if (character === "\r" && text[index + 1] === "\n") { index++; }
            row.push(cell); rows.push(row); row = []; cell = ""; closed = false;
        } else if (character === '"' && !cell && !closed) { quoted = true; }
        else {
            if (closed || character === '"') { throw new Error("Invalid quoted device data summary CSV cell."); }
            cell += character;
        }
    }
    if (quoted) { throw new Error("Incomplete quoted device data summary CSV cell."); }
    if (cell || row.length || closed) { row.push(cell); rows.push(row); }
    return rows.filter((entry) => entry.some((value) => value !== ""));
}

export function createDataSummaryCodec(schema: AnySchema) {
    const validate: ValidateFunction<DataSummary> = new Ajv({ allErrors: true, strict: false }).compile<DataSummary>(schema);
    function check(value: unknown): DataSummary {
        if (!validate(value)) {
            throw new Error("Invalid device data summary: " + (validate.errors || []).slice(0, 8)
                .map((error) => `${error.instancePath || "/"} ${error.message}`).join("; "));
        }
        for (const shape of value.entityShapes) {
            if (shape.UntypedEntityCount > shape.EntityCount || shape.SampleUntypedEntities.length > shape.UntypedEntityCount ||
                shape.SampleTypedEntities.length > shape.EntityCount - shape.UntypedEntityCount ||
                shape.ObservationCount < shape.EntityCount || shapeTokens(shape.Shape).length !== shape.FieldCount ||
                shape.SampleUntypedEntities.some((id) => shape.SampleTypedEntities.includes(id))) {
                throw new Error("device data summary shape membership counts are inconsistent.");
            }
        }
        for (const field of value.fieldReport) {
            if (field.MinValue !== null && field.MaxValue !== null && field.MinValue > field.MaxValue) {
                throw new Error("device data summary numeric extrema are inconsistent.");
            }
            // Kusto dcount estimates can be slightly greater than the exact observation count.
            if (value.local?.origin === "samples" && field.DistinctValues > field.ObservationCount || field.EntityCount > field.ObservationCount ||
                field.IntegerOnly && field.ObservedType.split(/\s*\|\s*/).filter((type) => type !== "null").join("|") !== "number") {
                throw new Error("device data summary field counts or integer-only evidence are inconsistent.");
            }
        }
        if (new Set(value.entityShapes.map((shape) => shape.Shape)).size !== value.entityShapes.length ||
            new Set(value.fieldReport.map((field) => JSON.stringify([field.Source, field.Path]))).size !== value.fieldReport.length ||
            new Set(value.messageShapes.map((row) => JSON.stringify([row.EventKind, row.Component, row.MessageShape, row.MessageType ?? null, row.Paths ?? null])))
                .size !== value.messageShapes.length ||
            value.fieldDynamics && new Set(value.fieldDynamics.map((row) => JSON.stringify([row.Source, row.Path]))).size !== value.fieldDynamics.length) {
            throw new Error("device data summary contains duplicate shapes or field-report keys.");
        }
        for (const row of value.messageShapes) {
            if (row.Entities > row.Messages) { throw new Error("device data summary message-shape counts are inconsistent."); }
        }
        for (const field of value.local?.fields || []) {
            const shapes = (field.byShape || []).map((item) => item.shape);
            if (new Set(shapes).size !== shapes.length || shapes.some((shape) => shape >= value.entityShapes.length) ||
                (field.byShape || []).some((item) => item.min !== null && item.max !== null && item.min > item.max)) {
                throw new Error("device data summary per-layout evidence must reference existing shapes once, with consistent extrema.");
            }
        }
        const reported = new Set(value.fieldReport.map((field) => JSON.stringify([field.Source, field.Path])));
        for (const range of value.local?.exactRanges || []) {
            const shapes = (range.byShape || []).map((item) => item.shape);
            if (!reported.has(JSON.stringify([range.Source, range.Path])) || range.Min > range.Max || new Set(shapes).size !== shapes.length ||
                shapes.some((shape) => shape >= value.entityShapes.length) || (range.byShape || []).some((item) => item.min > item.max)) {
                throw new Error("device data summary exact ranges must reference summarized fields and existing shapes, with consistent extrema.");
            }
        }
        for (const row of value.fieldDynamics || []) {
            if (row.AvgDistinctPerDevice > row.MaxDistinctPerDevice || row.MinLength !== null && row.MaxLength !== null && row.MinLength > row.MaxLength) {
                throw new Error("device data summary field-dynamics evidence is inconsistent.");
            }
        }
        const fieldKeys = new Set(value.fieldReport.map((field) => JSON.stringify([field.Source, field.Path])));
        const unique = (keys: string[]): boolean => new Set(keys).size === keys.length;
        const decided = (value.decisions?.classifications || []).map((item) => JSON.stringify([item.source, item.path]));
        const context = (value.decisions?.fieldContext || []).map((item) => JSON.stringify([item.source, item.path]));
        const nullable = (value.decisions?.nullable || []).map((item) => JSON.stringify([item.source, item.path]));
        const events = (value.decisions?.events || []).map((item) => JSON.stringify([item.source, item.path]));
        if (!unique(decided) || !unique(context) || !unique(nullable) || !unique(events) ||
            [...decided, ...context, ...nullable, ...events].some((key) => !fieldKeys.has(key)) ||
            [...(value.decisions?.nullable || []), ...(value.decisions?.events || [])].some((item) => item.source !== "measurement") ||
            (value.decisions?.fieldContext || []).some((item) => !item.unit?.trim() && !item.description?.trim())) {
            throw new Error("device data summary decisions must reference each summarized field at most once.");
        }
        const shapes = new Set(value.entityShapes.map((shape) => shape.Shape));
        const types = value.decisions?.deviceTypes || [];
        const grouped = types.reduce<string[]>((all, group) => all.concat(group.shapes), []);
        const names = types.map((group) => group.name.trim().toLowerCase());
        if (!unique(grouped) || grouped.some((shape) => !shapes.has(shape)) || !unique(names) || names.some((name) => !name)) {
            throw new Error("device data summary device types must name unique groups of existing shapes, each shape at most once.");
        }
        const ids = types.filter((group) => group.id !== undefined).map((group) => group.id.trim().toLowerCase());
        if (types.some((group) => group.title !== undefined && !group.title.trim() || group.description !== undefined && !group.description.trim() ||
            group.id !== undefined && !isAbsoluteModelId(group.id.trim())) || !unique(ids)) {
            throw new Error("device data summary device type titles and descriptions must not be blank, and model IDs must be unique absolute URIs.");
        }
        return value;
    }
    /** Summaries saved before tags were removed may still list them; they no longer affect anything, so they are dropped. */
    function withoutLegacy(value: unknown): unknown {
        if (!isObject(value) || !isObject(value.decisions) || !("tags" in value.decisions || "fieldTags" in value.decisions)) { return value; }
        const decisions: JsonObject = { ...value.decisions };
        delete decisions.tags;
        delete decisions.fieldTags;
        const next: JsonObject = { ...value, decisions };
        if (Object.keys(decisions).every((key) => key === "version")) { delete next.decisions; }
        return next;
    }
    function importTables(exports: { name: string; text: string }[], threshold = 0.8): DataSummary {
        const tables = new Map<keyof DoTables, unknown[]>();
        function add(headers: string[], rows: unknown[], csv: boolean): void {
            if (new Set(headers).size !== headers.length) { throw new Error("device data summary column headers must be unique."); }
            const table = tableNames.find((key) => columns[key].every((column) => headers.includes(column)));
            if (!table || tables.has(table)) { throw new Error("device data summary tables must be recognizable and supplied exactly once each."); }
            const normalized = rows.map((row) => {
                if (!isObject(row)) { throw new Error("device data summary rows must be objects."); }
                const result: JsonObject = {};
                for (const column of columns[table]) {
                    let value = row[column];
                    if (table === "messageShapes" && value === null && ["Component", "MessageShape"].includes(column)) { value = ""; }
                    if (csv && typeof value === "string") {
                        if (value === "" && nullable.has(column)) { value = null; }
                        else if (arrays.has(column)) { value = json(value); }
                        else if (booleans.has(column)) {
                            if (!/^(true|false)$/i.test(value)) { throw new Error("device data summary boolean evidence must be true or false."); }
                            value = value.toLowerCase() === "true";
                        } else if (!strings.has(column)) {
                            const numeric = value.replace(/,/g, "");
                            if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(numeric))) {
                                throw new Error("Invalid numeric device data summary CSV column.");
                            }
                            value = Number(numeric);
                        }
                    }
                    result[column] = value;
                }
                return result;
            });
            tables.set(table, normalized);
        }
        for (const file of exports) {
            if (/\.csv$/i.test(file.name)) {
                const [header, ...rows] = readCsv(file.text);
                if (!header) {
                    const named = namedTable(file.name);
                    if (!named) { throw new Error("An empty device data summary CSV needs a recognized table filename."); }
                    add(columns[named], [], true); continue;
                }
                if (new Set(header).size !== header.length) { throw new Error("device data summary CSV needs unique column headers."); }
                add(header, rows.map((cells) => {
                    if (cells.length !== header.length) { throw new Error("device data summary CSV row length does not match its header."); }
                    return Object.fromEntries(header.map((column, index) => [column, cells[index]]));
                }), true);
                continue;
            }
            const value = json(file.text);
            if (isObject(value) && requiredTables.every((key) => Array.isArray(value[key]))) {
                for (const key of tableNames.filter((key) => Object.prototype.hasOwnProperty.call(value, key))) {
                    const rows = value[key];
                    if (!Array.isArray(rows)) { throw new Error("device data summary tables must be arrays."); }
                    add(columns[key], rows, false);
                }
            } else if (isObject(value) && Array.isArray(value.Tables)) {
                for (const table of value.Tables) {
                    if (!isObject(table) || !Array.isArray(table.Columns) || !Array.isArray(table.Rows)) { throw new Error("Invalid Kusto JSON result table."); }
                    const headers = table.Columns.map((column) => {
                        if (!isObject(column) || typeof column.ColumnName !== "string") { throw new Error("Invalid Kusto column definition."); }
                        return column.ColumnName;
                    });
                    if (!Object.values(columns).some((required) => required.every((column) => headers.includes(column)))) { continue; }
                    add(headers, table.Rows.map((row) => {
                        if (!Array.isArray(row) || row.length !== headers.length) { throw new Error("Invalid Kusto result row."); }
                        return Object.fromEntries(headers.map((column, index) => [column, row[index]]));
                    }), false);
                }
            } else if (Array.isArray(value)) {
                const named = namedTable(file.name);
                const headers = value.length && isObject(value[0]) ? Object.keys(value[0]) : named ? columns[named] : [];
                add(headers, value, false);
            } else { throw new Error("Expected five named device data summary tables (plus optional fieldDynamics), Kusto Tables JSON, or one table per file."); }
        }
        if (requiredTables.some((key) => !tables.has(key))) {
            throw new Error("Import all five device data summary tables: overview, fieldReport, entityShapes, components and messageShapes (fieldDynamics is optional).");
        }
        const summary = check({ ...Object.fromEntries(tables), local: {
            version: 1, origin: "kusto", membershipComplete: false, componentMode: "submodels",
            files: exports.map((file) => ({ name: file.name.split(/[\\/]/).pop(), records: 0, observations: 0, skipped: 0, truncated: false })),
            warnings: ["Imported Kusto results contain sampled entity IDs only. Complete assignment export requires complete membership data.",
                "Local per-entity monotonicity and formats are not available from aggregate result tables alone."],
            entities: [], relatedShapes: [], fields: [],
        } });
        summary.local.relatedShapes = relatedShapes(summary.entityShapes, threshold);
        if (summary.overview.reduce((sum, row) => sum + row.Observations, 0) < 100) {
            summary.local.warnings.push("Fewer than 100 observations; imported evidence may be incomplete.");
        }
        if (summary.fieldReport.some((row) => row.ObservedType.includes(" | "))) {
            summary.local.warnings.push("Observed field type conflicts require review.");
        }
        if (summary.overview.length === 1 && summary.overview[0].EventKind === "lifecycle") {
            summary.local.warnings.push("Only twin data is present; no measurement telemetry was observed.");
        } else if (summary.overview.length === 1 && summary.overview[0].EventKind === "measurement") {
            summary.local.warnings.push("Only measurement telemetry is present; no twin data was observed.");
        }
        if (summary.entityShapes.some((shape) => shape.ObservationCount < shape.EntityCount * 5)) {
            summary.local.warnings.push("Shape totals imply at least one device has fewer than 5 observations; import samples for per-device evidence.");
        }
        return summary;
    }
    return { parse: (text: string) => check(withoutLegacy(json(text))), serialize: (summary: DataSummary) => JSON.stringify(check(summary), null, 2) + "\n", importTables };
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import Ajv, { AnySchema, ValidateFunction } from "ajv";
import { isObject, JsonObject } from "../detect";
import { DoProfile, DoTables } from "./doModel";
import { relatedShapes } from "./doProfile";

const columns: { [K in keyof DoTables]: string[] } = {
    overview: ["EventKind", "Observations", "Entities", "TypedEntities", "UntypedEntities", "EntityTypeIds"],
    fieldReport: ["Source", "Path", "ObservedType", "IntegerOnly", "EntityCount", "EntityCoveragePct", "ObservationCount",
        "ObservationCoveragePct", "DistinctValues", "MinValue", "MaxValue", "SampleValues"],
    entityShapes: ["Shape", "EntityCount", "UntypedEntityCount", "ObservationCount", "ExistingEntityTypeIds",
        "SampleUntypedEntities", "SampleTypedEntities", "FieldCount"],
    components: ["Source", "Component", "EntityCount", "ObservationCount"],
};
const arrays = new Set(["EntityTypeIds", "SampleValues", "ExistingEntityTypeIds", "SampleUntypedEntities", "SampleTypedEntities"]);
const strings = new Set(["EventKind", "Source", "Path", "ObservedType", "Shape", "Component"]);

function json(text: string): unknown {
    try { return JSON.parse(text.replace(/^\uFEFF/, "")); }
    catch (error) {
        if (!(error instanceof SyntaxError)) { throw error; }
        throw new Error("Invalid DO profile JSON; parser details are omitted to protect sampled values.");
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
            if (closed || character === '"') { throw new Error("Invalid quoted DO profile CSV cell."); }
            cell += character;
        }
    }
    if (quoted) { throw new Error("Incomplete quoted DO profile CSV cell."); }
    if (cell || row.length || closed) { row.push(cell); rows.push(row); }
    return rows.filter((entry) => entry.some((value) => value !== ""));
}

export function createDoProfileCodec(schema: AnySchema) {
    const validate: ValidateFunction<DoProfile> = new Ajv({ allErrors: true, strict: false }).compile<DoProfile>(schema);
    function check(value: unknown): DoProfile {
        if (!validate(value)) {
            throw new Error("Invalid DO profile: " + (validate.errors || []).slice(0, 8)
                .map((error) => `${error.instancePath || "/"} ${error.message}`).join("; "));
        }
        for (const shape of value.entityShapes) {
            if (shape.UntypedEntityCount > shape.EntityCount || shape.SampleUntypedEntities.length > shape.UntypedEntityCount ||
                shape.SampleTypedEntities.length > shape.EntityCount - shape.UntypedEntityCount ||
                shape.ObservationCount < shape.EntityCount || shape.Shape.split("|").length !== shape.FieldCount ||
                shape.SampleUntypedEntities.some((id) => shape.SampleTypedEntities.includes(id))) {
                throw new Error("DO profile shape membership counts are inconsistent.");
            }
        }
        for (const field of value.fieldReport) {
            if (field.MinValue !== null && field.MaxValue !== null && field.MinValue > field.MaxValue) {
                throw new Error("DO profile numeric extrema are inconsistent.");
            }
            if (field.DistinctValues > field.ObservationCount || field.EntityCount > field.ObservationCount ||
                field.IntegerOnly && field.ObservedType !== "number") {
                throw new Error("DO profile field counts or integer-only evidence are inconsistent.");
            }
        }
        if (new Set(value.entityShapes.map((shape) => shape.Shape)).size !== value.entityShapes.length ||
            new Set(value.fieldReport.map((field) => JSON.stringify([field.Source, field.Path]))).size !== value.fieldReport.length) {
            throw new Error("DO profile contains duplicate shapes or field-report keys.");
        }
        return value;
    }
    function importTables(exports: { name: string; text: string }[], threshold = 0.8): DoProfile {
        const tables = new Map<keyof DoTables, unknown[]>();
        function add(headers: string[], rows: unknown[], csv: boolean): void {
            if (new Set(headers).size !== headers.length) { throw new Error("DO profile column headers must be unique."); }
            const table = (Object.keys(columns) as (keyof DoTables)[]).find((key) => columns[key].every((column) => headers.includes(column)));
            if (!table || tables.has(table)) { throw new Error("DO profile tables must be recognizable and supplied exactly once each."); }
            const normalized = rows.map((row) => {
                if (!isObject(row)) { throw new Error("DO profile rows must be objects."); }
                const result: JsonObject = {};
                for (const column of columns[table]) {
                    let value = row[column];
                    if (csv && typeof value === "string") {
                        if (arrays.has(column)) { value = json(value); }
                        else if (column === "IntegerOnly") {
                            if (!/^(true|false)$/i.test(value)) { throw new Error("DO profile IntegerOnly must be true or false."); }
                            value = value.toLowerCase() === "true";
                        } else if (!strings.has(column)) {
                            if (value === "" && ["MinValue", "MaxValue"].includes(column)) { value = null; }
                            else {
                                if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) {
                                    throw new Error("Invalid numeric DO profile CSV column.");
                                }
                                value = Number(value);
                            }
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
                if (!header || new Set(header).size !== header.length) { throw new Error("DO profile CSV needs unique column headers."); }
                add(header, rows.map((cells) => {
                    if (cells.length !== header.length) { throw new Error("DO profile CSV row length does not match its header."); }
                    return Object.fromEntries(header.map((column, index) => [column, cells[index]]));
                }), true);
                continue;
            }
            const value = json(file.text);
            if (isObject(value) && Object.keys(columns).every((key) => Array.isArray(value[key]))) {
                for (const key of Object.keys(columns) as (keyof DoTables)[]) {
                    const rows = value[key];
                    if (!Array.isArray(rows)) { throw new Error("DO profile tables must be arrays."); }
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
                const named = (Object.keys(columns) as (keyof DoTables)[]).find((key) => file.name.toLowerCase().includes(key.toLowerCase()));
                const headers = value.length && isObject(value[0]) ? Object.keys(value[0]) : named ? columns[named] : [];
                add(headers, value, false);
            } else { throw new Error("Expected four named DO profile tables, Kusto Tables JSON, or one table per file."); }
        }
        if (tables.size !== 4) { throw new Error("Import all four DO profile tables: overview, fieldReport, entityShapes and components."); }
        const profile = check({ ...Object.fromEntries(tables), local: {
            version: 1, origin: "kusto", membershipComplete: false, componentMode: "nested",
            files: exports.map((file) => ({ name: file.name.split(/[\\/]/).pop(), records: 0, observations: 0, skipped: 0, truncated: false })),
            warnings: ["Imported Kusto results contain sampled entity IDs only. Complete assignment export requires complete membership data.",
                "Local per-entity monotonicity and formats are not available from the four result tables alone."],
            entities: [], relatedShapes: [], fields: [],
        } });
        profile.local.relatedShapes = relatedShapes(profile.entityShapes, threshold);
        if (profile.overview.reduce((sum, row) => sum + row.Observations, 0) < 100) {
            profile.local.warnings.push("Fewer than 100 observations; imported evidence may be incomplete.");
        }
        if (profile.fieldReport.some((row) => row.ObservedType.includes(" | "))) {
            profile.local.warnings.push("Observed field type conflicts require review.");
        }
        if (profile.overview.length === 1 && profile.overview[0].EventKind === "lifecycle") {
            profile.local.warnings.push("Only twin data is present; no measurement telemetry was observed.");
        } else if (profile.overview.length === 1 && profile.overview[0].EventKind === "measurement") {
            profile.local.warnings.push("Only measurement telemetry is present; no twin data was observed.");
        }
        if (profile.entityShapes.some((shape) => shape.ObservationCount < shape.EntityCount * 5)) {
            profile.local.warnings.push("Shape totals imply at least one device has fewer than 5 observations; import samples for per-device evidence.");
        }
        return profile;
    }
    return { parse: (text: string) => check(json(text)), serialize: (profile: DoProfile) => JSON.stringify(check(profile), null, 2) + "\n", importTables };
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Rows pasted from the Fabric result grid (tab-separated with a header row) or text from a dropped file
// (CSV, a JSON array or JSON Lines), turned into records the importer reads.

import { isObject } from "../detect";
import { Cancellation } from "../output";
import { toObservation } from "../samples/observation";
import { readSampleRecords } from "./source";

export const maxPastedCharacters = 50 * 1024 * 1024;
export const maxPastedRows = 100000;

function cell(text: string): unknown {
    let value = text;
    if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) { value = value.slice(1, -1).replace(/""/g, "\""); }
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try { return JSON.parse(trimmed); } catch { /* not JSON: keep the text */ }
    }
    return value;
}

/** Tab-separated rows with a header row, as copied from a Fabric or Azure Data Explorer result grid. */
function tabRows(text: string): Record<string, unknown>[] {
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    const header = lines.shift().split("\t").map((name) => name.trim());
    if (header.some((name) => !name) || new Set(header).size !== header.length) { throw new Error("The pasted rows need a header row with unique column names."); }
    return lines.map((line, index) => {
        const cells = line.split("\t");
        if (cells.length > header.length) { throw new Error(`Pasted row ${index + 1} has more cells than the header row.`); }
        return Object.fromEntries(header.map((name, column) => [name, cell(cells[column] ?? "")]));
    });
}

/** Records from pasted or dropped text: tab-separated grid rows, CSV, a JSON array, JSON Lines or one JSON object. */
export async function recordsFromText(text: string, token: Cancellation = { isCancellationRequested: false }): Promise<unknown[]> {
    if (text.length > maxPastedCharacters) { throw new Error("The pasted text is larger than 50 MB; export a file instead."); }
    const body = text.replace(/^\uFEFF/, "");
    const first = body.split(/\r?\n/, 1)[0];
    let records: unknown[];
    if (!body.trim()) { throw new Error("Nothing to add: the text is empty."); }
    if (first.includes("\t") && !/^\s*[[{]/.test(first)) {
        records = tabRows(body);
    } else {
        const format = /^\s*[[{]/.test(body) ? "auto" : "csv";
        records = [];
        for await (const record of readSampleRecords((async function* () { yield body; })(), token, format)) {
            records.push(record);
            if (records.length > maxPastedRows) { break; }
        }
    }
    if (records.length > maxPastedRows) { throw new Error(`Paste at most ${maxPastedRows.toLocaleString("en-US")} rows; export a file for more.`); }
    if (!records.length) { throw new Error("No rows were found in the text."); }
    return records;
}

export interface RowKinds { rows: number; telemetry: number; twin: number; other: number; }
/** How many records are telemetry, twin updates or something else (for example statistics results). */
export function rowKinds(records: unknown[]): RowKinds {
    const kinds: RowKinds = { rows: records.length, telemetry: 0, twin: 0, other: 0 };
    for (const record of records) {
        let kind: string | undefined;
        try { kind = toObservation(record)?.event_kind; } catch { kind = undefined; }
        if (kind === "lifecycle") { kinds.twin++; } else if (kind) { kinds.telemetry++; } else { kinds.other++; }
    }
    return kinds;
}

/** True when the records are statistics query results (EntityId, Source, Path, Min, Max, Count) rather than samples. */
export function isStatisticsRows(records: unknown[]): boolean {
    const first = records[0];
    return isObject(first) && ["EntityId", "Source", "Path", "Min", "Max", "Count"].every((name) => Object.prototype.hasOwnProperty.call(first, name));
}

/** A short description of rows for the developer: "56 rows · twin updates". */
export function describeKinds(kinds: RowKinds): string {
    const parts = [kinds.telemetry ? "telemetry" : "", kinds.twin ? "twin updates" : ""].filter(Boolean);
    return `${kinds.rows.toLocaleString("en-US")} row${kinds.rows === 1 ? "" : "s"} · ${parts.length ? parts.join(" and ") : "no DO Observations found"}`;
}

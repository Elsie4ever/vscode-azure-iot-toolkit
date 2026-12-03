// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { createReadStream } from "fs";
import * as path from "path";
import { Cancellation, checkCancellation } from "../output";

export type SampleFormat = "auto" | "json" | "jsonl" | "csv";

export interface TelemetrySource {
    name: string;
    records(token: Cancellation): AsyncIterable<unknown>;
}

function parseRecord(text: string, index: number): unknown {
    try {
        return JSON.parse(text);
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        // JSON.parse error messages can include raw customer values.
        throw new Error(`Invalid telemetry JSON at record ${index}.`);
    }
}

export async function* readSampleRecords(
    chunks: AsyncIterable<string>, token: Cancellation, format: SampleFormat = "auto", maxRecordCharacters = 1024 * 1024,
): AsyncIterable<unknown> {
    if (!Number.isInteger(maxRecordCharacters) || maxRecordCharacters < 1) {
        throw new Error("The telemetry record size limit must be a positive integer.");
    }
    if (format === "csv") {
        yield* readCsvRecords(chunks, token, maxRecordCharacters);
        return;
    }
    let mode: SampleFormat = format;
    let started = false;
    let closed = false;
    let expectValue = false;
    let buffer = "";
    let depth = 0;
    let quoted = false;
    let escaped = false;
    let record = 0;
    let first = true;
    for await (const chunk of chunks) {
        checkCancellation(token);
        for (const character of chunk) {
            if (first) {
                first = false;
                if (character === "\uFEFF") {
                    continue;
                }
            }
            if (mode === "auto") {
                if (/\s/.test(character)) {
                    continue;
                }
                mode = character === "[" ? "json" : "jsonl";
            }
            if (mode === "jsonl") {
                if (character === "\n") {
                    if (buffer.trim()) {
                        checkCancellation(token);
                        yield parseRecord(buffer, ++record);
                    }
                    buffer = "";
                } else {
                    buffer += character;
                }
            } else if (!started) {
                if (/\s/.test(character)) {
                    continue;
                }
                if (character !== "[") {
                    throw new Error("Telemetry JSON input must be an array; use JSON Lines for individual records.");
                }
                started = true;
            } else if (closed) {
                if (!/\s/.test(character)) {
                    throw new Error("Unexpected content after the telemetry JSON array.");
                }
            } else if (!quoted && depth === 0 && (character === "," || character === "]")) {
                if (!buffer.trim() && (character === "," || expectValue)) {
                    throw new Error(`Missing telemetry JSON value at record ${record + 1}.`);
                }
                if (buffer.trim()) {
                    checkCancellation(token);
                    yield parseRecord(buffer, ++record);
                    buffer = "";
                }
                closed = character === "]";
                expectValue = character === ",";
            } else {
                buffer += character;
                if (quoted) {
                    if (escaped) {
                        escaped = false;
                    } else if (character === "\\") {
                        escaped = true;
                    } else if (character === '"') {
                        quoted = false;
                    }
                } else if (character === '"') {
                    quoted = true;
                } else if (character === "{" || character === "[") {
                    depth++;
                } else if (character === "}" || character === "]") {
                    depth--;
                    if (depth < 0) {
                        throw new Error(`Unbalanced telemetry JSON at record ${record + 1}.`);
                    }
                }
            }
            if (buffer.length > maxRecordCharacters) {
                throw new Error(`Telemetry record ${record + 1} exceeds the ${maxRecordCharacters} character size limit.`);
            }
        }
    }
    checkCancellation(token);
    if (mode === "jsonl" && buffer.trim()) {
        yield parseRecord(buffer, ++record);
    } else if (mode === "json" && (!started || !closed || quoted || depth !== 0)) {
        throw new Error("Incomplete telemetry JSON array.");
    } else if (mode === "auto") {
        throw new Error("The telemetry sample file is empty.");
    }
}

/** Header names of device data summary tables, which belong to Import Device Data Summary rather than sample import. */
const summaryColumns = [["Source", "Path", "ObservedType"], ["EventKind", "Observations", "Entities"], ["Shape", "EntityCount"]];

/**
 * Streams CSV exports (for example Fabric Eventhouse "data,headers,user_headers" or flattened DO Observation columns).
 * Each row becomes an object keyed by the header; cells holding a JSON object or array are parsed.
 */
async function* readCsvRecords(chunks: AsyncIterable<string>, token: Cancellation, maxRecordCharacters: number): AsyncIterable<unknown> {
    let header: string[] | undefined;
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    let quotePending = false;
    let closed = false;
    let skipLineFeed = false;
    let first = true;
    let record = 0;
    let size = 0;
    const toRecord = (cells: string[]): unknown => {
        if (!header) {
            if (cells.some((name) => !name.trim()) || new Set(cells).size !== cells.length) {
                throw new Error("The CSV header must name every column exactly once.");
            }
            if (summaryColumns.some((names) => names.every((name) => cells.includes(name)))) {
                throw new Error("This CSV is a device data summary table, not observation samples. Use Azure IoT Hub: Import Device Data Summary.");
            }
            header = cells;
            return undefined;
        }
        record++;
        if (cells.length !== header.length) {
            throw new Error(`CSV record ${record} has ${cells.length} columns; the header has ${header.length}.`);
        }
        const value: { [name: string]: unknown } = Object.create(null);
        header.forEach((name, index) => {
            const text = cells[index];
            const trimmed = text.trim();
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
                try { value[name] = JSON.parse(trimmed); }
                // JSON.parse error messages can include raw customer values.
                catch { throw new Error(`Invalid JSON in CSV column "${name}" at record ${record}.`); }
            } else {
                value[name] = text;
            }
        });
        return value;
    };
    const endRow = (): unknown => {
        row.push(cell);
        const cells = row;
        row = []; cell = ""; closed = false; size = 0;
        return cells.length === 1 && cells[0] === "" ? undefined : toRecord(cells);
    };
    for await (const chunk of chunks) {
        checkCancellation(token);
        for (const character of chunk) {
            if (first) {
                first = false;
                if (character === "\uFEFF") { continue; }
            }
            if (skipLineFeed) {
                skipLineFeed = false;
                if (character === "\n") { continue; }
            }
            if (quotePending) {
                quotePending = false;
                if (character === '"') { cell += '"'; continue; }
                quoted = false;
                closed = true;
            }
            if (quoted) {
                if (character === '"') { quotePending = true; } else { cell += character; }
            } else if (character === ",") {
                row.push(cell); cell = ""; closed = false;
            } else if (character === "\n" || character === "\r") {
                skipLineFeed = character === "\r";
                const value = endRow();
                if (value !== undefined) { checkCancellation(token); yield value; }
                continue;
            } else if (character === '"' && !cell && !closed) {
                quoted = true;
            } else {
                if (closed || character === '"') { throw new Error(`Invalid quoted CSV cell at record ${record + 1}.`); }
                cell += character;
            }
            if (++size > maxRecordCharacters) {
                throw new Error(`Telemetry record ${record + 1} exceeds the ${maxRecordCharacters} character size limit.`);
            }
        }
    }
    checkCancellation(token);
    if (quoted && !quotePending) { throw new Error(`Incomplete quoted CSV cell at record ${record + 1}.`); }
    if (quotePending) { closed = true; }
    if (cell || row.length || closed) {
        const value = endRow();
        if (value !== undefined) { yield value; }
    }
    if (!header) { throw new Error("The telemetry sample file is empty."); }
}

export function fileTelemetrySource(filePath: string, format: SampleFormat = "auto"): TelemetrySource {
    const resolved = format === "auto" && /\.csv$/i.test(filePath) ? "csv" : format;
    return {
        name: path.basename(filePath),
        async *records(token) {
            const stream = createReadStream(filePath, { encoding: "utf8", highWaterMark: 64 * 1024 });
            try {
                const chunks: AsyncIterable<string> = stream;
                yield* readSampleRecords(chunks, token, resolved);
            } finally {
                stream.destroy();
            }
        },
    };
}

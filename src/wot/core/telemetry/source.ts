// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { createReadStream } from "fs";
import * as path from "path";
import { Cancellation, checkCancellation } from "../output";

export type SampleFormat = "auto" | "json" | "jsonl";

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

export function fileTelemetrySource(filePath: string, format: SampleFormat = "auto"): TelemetrySource {
    return {
        name: path.basename(filePath),
        async *records(token) {
            const stream = createReadStream(filePath, { encoding: "utf8", highWaterMark: 64 * 1024 });
            try {
                const chunks: AsyncIterable<string> = stream;
                yield* readSampleRecords(chunks, token, format);
            } finally {
                stream.destroy();
            }
        },
    };
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject, JsonObject } from "../detect";
import { Cancellation } from "../output";
import { TelemetrySource } from "../telemetry/source";

export interface DoObservation {
    entity_id: string;
    entity_type_id: string | null;
    event_time?: string;
    event_kind: string;
    payload: { value: unknown };
}

export type SampleSource = TelemetrySource;

export function sanitizeValue(value: unknown, depth = 0): unknown {
    if (depth > 32) { throw new Error("DO sample exceeds the 32-level nesting limit."); }
    if (typeof value === "number" && !Number.isFinite(value)) { throw new Error("DO sample contains a non-finite number."); }
    if (Array.isArray(value)) { return value.map((item) => sanitizeValue(item, depth + 1)); }
    if (!isObject(value)) { return value; }
    const result: JsonObject = Object.create(null);
    for (const [key, child] of Object.entries(value)) {
        if (!key.startsWith("$")) { result[key] = sanitizeValue(child, depth + 1); }
    }
    return result;
}

export function toObservation(record: unknown): DoObservation | undefined {
    if (!isObject(record)) { throw new Error("A DO sample record must be a JSON object."); }
    const row = isObject(record.data) ? record.data : record;
    if (Object.prototype.hasOwnProperty.call(row, "entity_id")) {
        if (typeof row.entity_id !== "string" || !row.entity_id.trim() || typeof row.event_kind !== "string" || !row.event_kind.trim() ||
            (row.entity_type_id !== undefined && row.entity_type_id !== null && typeof row.entity_type_id !== "string") ||
            !isObject(row.payload) || !Object.prototype.hasOwnProperty.call(row.payload, "value") ||
            (row.event_time !== undefined && typeof row.event_time !== "string")) {
            throw new Error("Invalid DO Observation identity, event kind, time or payload.value.");
        }
        return { entity_id: row.entity_id, entity_type_id: typeof row.entity_type_id === "string" ? row.entity_type_id || null : null, event_kind: row.event_kind,
            ...(typeof row.event_time === "string" ? { event_time: row.event_time } : {}), payload: { value: sanitizeValue(row.payload.value) } };
    }
    if (!isObject(row.headers) || !Object.prototype.hasOwnProperty.call(row, "payload")) {
        throw new Error("Expected a DO Observation, Eventhouse data row, or raw IoT Hub envelope.");
    }
    const headers = new Map<string, string>();
    for (const [key, value] of Object.entries(row.headers)) {
        if (typeof value !== "string" || headers.has(key.toLowerCase())) {
            throw new Error("Raw IoT Hub headers must be strings with unique case-insensitive names.");
        }
        headers.set(key.toLowerCase(), value);
    }
    const kind = headers.get("cloudevents_type");
    if (kind && kind !== "Telemetry") { return; }
    const entity = headers.get("cloudevents_subject") || headers.get("iothub-connection-device-id");
    if (!entity) { throw new Error("The raw IoT Hub sample has no source ID; supply DO Observations with entity_id."); }
    const time = headers.get("cloudevents_time") || headers.get("iothub-enqueuedtime");
    return { entity_id: entity, entity_type_id: null, event_kind: "measurement", ...(time ? { event_time: time } : {}),
        payload: { value: sanitizeValue(row.payload) } };
}

export async function* observationRecords(source: SampleSource, token: Cancellation): AsyncIterable<DoObservation> {
    for await (const record of source.records(token)) {
        const observation = toObservation(record);
        if (observation) { yield observation; }
    }
}

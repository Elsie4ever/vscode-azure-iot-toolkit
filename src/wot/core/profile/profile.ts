// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject } from "../detect";
import { Cancellation, checkCancellation } from "../output";
import { defaultEnvelopeMapping, EnvelopeMapping, normalizeMessage } from "../telemetry/normalize";
import { TelemetrySource } from "../telemetry/source";
import { suggestGroups } from "./grouping";
import { FieldProfile, TelemetryProfile } from "./model";
import { FieldAccumulator, finishField, mergeField, newField, observe } from "./statistics";

export interface ProfileOptions {
    maxMessages?: number;
    groupSimilarityThreshold?: number;
    envelopeMapping?: Partial<EnvelopeMapping>;
    distinctLimit?: number;
    maxDevices?: number;
    maxFields?: number;
    maxFieldDevicePairs?: number;
    maxDepth?: number;
}

interface DeviceBucket {
    deviceId?: string;
    messages: number;
    fields: Map<string, FieldAccumulator>;
}

function positiveInteger(value: number, label: string): number {
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error(`${label} must be a positive integer.`);
    }
    return value;
}

function segment(value: string): string {
    return value.replace(/~/g, "~0").replace(/\//g, "~1");
}

export async function profileTelemetry(
    sources: TelemetrySource[], options: ProfileOptions = {}, token: Cancellation = { isCancellationRequested: false },
    progress: (messagesRead: number) => void = () => undefined,
): Promise<TelemetryProfile> {
    const maxMessages = positiveInteger(options.maxMessages ?? 10000, "Message limit");
    const distinctLimit = positiveInteger(options.distinctLimit ?? 64, "Distinct-value limit");
    const maxDevices = positiveInteger(options.maxDevices ?? 1024, "Device limit");
    const maxFields = positiveInteger(options.maxFields ?? 4096, "Field limit");
    const maxPairs = positiveInteger(options.maxFieldDevicePairs ?? 50000, "Field/device pair limit");
    const maxDepth = positiveInteger(options.maxDepth ?? 32, "Nesting limit");
    const threshold = options.groupSimilarityThreshold ?? 0.8;
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
        throw new Error("Group similarity threshold must be between 0 and 1.");
    }
    const mapping: EnvelopeMapping = JSON.parse(JSON.stringify({ ...defaultEnvelopeMapping, ...options.envelopeMapping }));
    for (const value of Object.values(mapping)) {
        if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
            throw new Error("Envelope mapping lists must contain strings.");
        }
    }
    const summary: TelemetryProfile["source"] = { fileNames: [], messagesRead: 0, messagesAccepted: 0, filteredMessages: 0,
        invalidPayloads: 0, unidentifiedMessages: 0, invalidTimes: 0, deviceCount: 0, truncated: false };
    const devices = new Map<string, DeviceBucket>();
    const overall = new Map<string, FieldAccumulator>();
    let pairs = 0;
    let startTime = Infinity;
    let endTime = -Infinity;

    function walk(
        bucket: DeviceBucket, device: string, value: unknown, fieldPath: string, source: FieldProfile["source"],
        seen: Set<string>, time: number | undefined, depth: number, arrayItem: boolean,
    ): void {
        if (depth > maxDepth) {
            throw new Error(`Telemetry exceeds the ${maxDepth} nesting-depth limit.`);
        }
        if (typeof value === "number" && !Number.isFinite(value)) {
            throw new Error("Telemetry contains a non-finite numeric value.");
        }
        if (fieldPath) {
            const key = `${source}:${fieldPath}`;
            if (!overall.has(key)) {
                if (overall.size >= maxFields) {
                    throw new Error(`Telemetry exceeds the ${maxFields} distinct-field limit.`);
                }
                overall.set(key, newField(key, fieldPath, source));
            }
            if (!bucket.fields.has(key)) {
                if (++pairs > maxPairs) {
                    throw new Error(`Telemetry exceeds the ${maxPairs} field/device-pair limit.`);
                }
                bucket.fields.set(key, newField(key, fieldPath, source));
            }
            const first = !seen.has(key);
            observe(overall.get(key), value, device, bucket.deviceId !== undefined, time, first, distinctLimit, !arrayItem);
            observe(bucket.fields.get(key), value, device, bucket.deviceId !== undefined, time, first, distinctLimit, !arrayItem);
            seen.add(key);
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                walk(bucket, device, item, `${fieldPath}/0`, source, seen, time, depth + 1, true);
            }
        } else if (isObject(value)) {
            for (const [name, child] of Object.entries(value)) {
                walk(bucket, device, child, `${fieldPath}/${segment(name)}`, source, seen, time, depth + 1, arrayItem);
            }
        }
    }

    outer: for (const source of sources) {
        checkCancellation(token);
        summary.fileNames.push(source.name.split(/[\\/]/).pop());
        for await (const record of source.records(token)) {
            checkCancellation(token);
            if (summary.messagesRead === maxMessages) {
                summary.truncated = true;
                break outer;
            }
            summary.messagesRead++;
            const message = normalizeMessage(record, mapping);
            if (message.messageType && mapping.acceptedMessageTypes.length && !mapping.acceptedMessageTypes.includes(message.messageType)) {
                summary.filteredMessages++;
            } else if (!isObject(message.payload)) {
                summary.invalidPayloads++;
            } else {
                summary.messagesAccepted++;
                const key = message.deviceId === undefined ? "unidentified" : `device:${message.deviceId}`;
                let bucket = devices.get(key);
                if (!bucket) {
                    if (devices.size >= maxDevices) {
                        throw new Error(`Telemetry exceeds the ${maxDevices} device-stream limit.`);
                    }
                    bucket = { ...(message.deviceId !== undefined ? { deviceId: message.deviceId } : {}), messages: 0, fields: new Map() };
                    devices.set(key, bucket);
                }
                bucket.messages++;
                if (message.deviceId === undefined) {
                    summary.unidentifiedMessages++;
                }
                let time: number | undefined;
                if (message.time !== undefined) {
                    const parsed = Date.parse(message.time);
                    if (Number.isFinite(parsed)) {
                        time = parsed;
                        startTime = Math.min(startTime, time);
                        endTime = Math.max(endTime, time);
                    } else {
                        summary.invalidTimes++;
                    }
                }
                const seen = new Set<string>();
                walk(bucket, key, message.payload, "", "payload", seen, time, 0, false);
                walk(bucket, key, message.applicationProperties, "", "applicationProperty", seen, time, 0, false);
            }
            if (summary.messagesRead % 100 === 0) {
                progress(summary.messagesRead);
                await new Promise<void>((resolve) => setImmediate(resolve));
            }
        }
    }
    checkCancellation(token);
    progress(summary.messagesRead);
    checkCancellation(token);
    summary.deviceCount = [...devices.values()].filter((device) => device.deviceId !== undefined).length;
    if (Number.isFinite(startTime)) {
        summary.timeRange = { start: new Date(startTime).toISOString(), end: new Date(endTime).toISOString() };
    }
    const sortedFields = (fields: Map<string, FieldAccumulator>, messages: number, deviceCount: number) =>
        [...fields.values()].sort((a, b) => a.key.localeCompare(b.key)).map((field) => finishField(field, messages, deviceCount));
    const groups = suggestGroups([...devices].map(([key, device]) => ({
        key, identified: device.deviceId !== undefined,
        fields: new Set([...device.fields.values()].filter((field) => field.source === "payload").map((field) => field.path)),
    })), threshold);
    const profileGroups = groups.map((keys, index) => {
        const fields = new Map<string, FieldAccumulator>();
        const members = keys.map((key) => devices.get(key));
        const messages = members.reduce((sum, member) => sum + member.messages, 0);
        const deviceIds = members.filter((member) => member.deviceId !== undefined).map((member) => member.deviceId).sort();
        for (const member of members) {
            for (const [key, field] of member.fields) {
                if (!fields.has(key)) {
                    fields.set(key, newField(key, field.path, field.source));
                }
                mergeField(fields.get(key), field, distinctLimit);
            }
        }
        return { name: `device-type-${index + 1}`, deviceIds, includesUnidentified: members.some((member) => member.deviceId === undefined),
            messages, fields: sortedFields(fields, messages, deviceIds.length) };
    });
    const shared = profileGroups.length > 1 ? profileGroups[0].fields
        .filter((field) => field.source === "payload" && profileGroups.every((group) => group.fields.some((item) => item.key === field.key)))
        .map((field) => field.key) : [];
    for (const [index, group] of profileGroups.entries()) {
        const distinctive = group.fields.filter((field) => field.source === "payload" && !shared.includes(field.key) &&
            field.path.split("/").length === 2 && field.suggestedCategory !== "metadata").slice(0, 2);
        const label = distinctive.map((field) => field.path.slice(1).replace(/[^a-z0-9-]/gi, "-")).join("-");
        group.name = label ? `${label}-${index + 1}` : group.includesUnidentified ? "unidentified-device" : `device-type-${index + 1}`;
        group.fields.forEach((field) => { field.shared = shared.includes(field.key); });
    }
    const fields = sortedFields(overall, summary.messagesAccepted, summary.deviceCount);
    fields.forEach((field) => { field.shared = shared.includes(field.key); });
    const warnings: string[] = [];
    if (summary.truncated) {
        warnings.push(`Sample truncated at ${maxMessages} records. Statistics cover only the processed prefix.`);
    }
    if (summary.invalidPayloads) {
        warnings.push(`${summary.invalidPayloads} non-object payloads were skipped.`);
    }
    if (summary.invalidTimes) {
        warnings.push(`${summary.invalidTimes} invalid envelope times were ignored.`);
    }
    if (summary.unidentifiedMessages) {
        warnings.push("Messages without device IDs are kept in a separate single group; per-device identity is unknown.");
    }
    if (fields.some((field) => field.distinctCountCapped)) {
        warnings.push("Distinct counts are lower bounds where capped. Top values are tracked strings, not guaranteed global heavy hitters; " +
            "group counts may also be lower bounds when device summaries were capped.");
    }
    if (fields.some((field) => field.valuesTruncated)) {
        warnings.push("String values longer than 256 characters are not retained in top values.");
    }
    for (const group of profileGroups) {
        if (!group.fields.some((field) => field.source === "payload" && field.include)) {
            warnings.push(`${group.name}: no device data fields are selected; payload may contain only message metadata.`);
        }
    }
    if (!summary.messagesAccepted) {
        warnings.push("No JSON object telemetry payloads matched the message filter.");
    }
    return {
        version: 1, source: summary, envelopeMapping: mapping, groupSimilarityThreshold: threshold,
        fields, devices: [...devices.values()].map((device) => ({
            ...(device.deviceId !== undefined ? { deviceId: device.deviceId } : {}),
            messages: device.messages, fields: sortedFields(device.fields, device.messages, device.deviceId !== undefined ? 1 : 0),
        })).sort((a, b) => (a.deviceId || "").localeCompare(b.deviceId || "")),
        groups: profileGroups, sharedFields: shared, warnings,
    };
}

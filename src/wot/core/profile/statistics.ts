// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject } from "../detect";
import { FieldCategory, FieldProfile, JsonType } from "./model";

interface Sequence {
    count: number;
    last: number;
    lastTime?: number;
    increasing: boolean;
    unitSteps: boolean;
}

export interface FieldAccumulator {
    key: string;
    path: string;
    source: FieldProfile["source"];
    messages: number;
    observations: number;
    devices: Set<string>;
    types: Partial<Record<JsonType, number>>;
    distinct: Map<string, number>;
    strings: Map<string, number>;
    distinctCapped: boolean;
    stringsTruncated: boolean;
    formats: Map<NonNullable<FieldProfile["format"]>, number>;
    numericCount: number;
    minimum: number;
    maximum: number;
    integerOnly: boolean;
    trueCount: number;
    series: Map<string, Sequence>;
}

export function newField(key: string, fieldPath: string, source: FieldProfile["source"]): FieldAccumulator {
    return { key, path: fieldPath, source, messages: 0, observations: 0, devices: new Set(), types: {},
        distinct: new Map(), strings: new Map(), distinctCapped: false, stringsTruncated: false, formats: new Map(),
        numericCount: 0, minimum: Infinity, maximum: -Infinity, integerOnly: true, trueCount: 0, series: new Map() };
}

function increment<K>(map: Map<K, number>, key: K, amount = 1): void {
    map.set(key, (map.get(key) || 0) + amount);
}

function formatOf(value: string): FieldProfile["format"] | undefined {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value) {
        return "date";
    }
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))) {
        return "date-time";
    }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        return "uuid";
    }
    if (/^[a-z][a-z0-9+.-]*:\S+$/i.test(value)) {
        try {
            new URL(value);
            return "uri";
        } catch (error) {
            if (!(error instanceof TypeError)) {
                throw error;
            }
        }
    }
    return undefined;
}

function typeOf(value: unknown, inferHeader: boolean): { type: JsonType; numeric?: number; boolean?: boolean } {
    if (value === null) {
        return { type: "null" };
    }
    if (typeof value === "number") {
        return { type: Number.isInteger(value) ? "integer" : "number", numeric: value };
    }
    if (typeof value === "boolean") {
        return { type: "boolean", boolean: value };
    }
    if (typeof value === "string") {
        if (inferHeader && /^(?:true|false)$/.test(value)) {
            return { type: "boolean", boolean: value === "true" };
        }
        if (inferHeader && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
            const number = Number(value);
            if (Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number))) {
                return { type: Number.isInteger(number) ? "integer" : "number", numeric: number };
            }
        }
        return { type: "string" };
    }
    return { type: Array.isArray(value) ? "array" : "object" };
}

export function observe(
    field: FieldAccumulator, value: unknown, device: string, identified: boolean, time: number | undefined,
    firstInMessage: boolean, distinctLimit: number, trackSequence: boolean,
): void {
    const observed = typeOf(value, field.source === "applicationProperty");
    field.observations++;
    field.types[observed.type] = (field.types[observed.type] || 0) + 1;
    if (firstInMessage) {
        field.messages++;
    }
    if (identified) {
        field.devices.add(device);
    }
    if (!isObject(value) && !Array.isArray(value)) {
        if (typeof value === "string" && value.length > 256) {
            field.stringsTruncated = true;
            field.distinctCapped = true;
        } else {
            const key = JSON.stringify(value);
            if (field.distinct.has(key) || field.distinct.size < distinctLimit) {
                increment(field.distinct, key);
            } else {
                field.distinctCapped = true;
            }
            if (typeof value === "string" && (field.strings.has(value) || field.strings.size < distinctLimit)) {
                increment(field.strings, value);
            }
        }
    }
    if (typeof value === "string") {
        const format = formatOf(value);
        if (format) {
            increment(field.formats, format);
        }
    }
    if (observed.boolean === true) {
        field.trueCount++;
    }
    if (observed.numeric !== undefined) {
        const number = observed.numeric;
        field.numericCount++;
        field.minimum = Math.min(field.minimum, number);
        field.maximum = Math.max(field.maximum, number);
        field.integerOnly = field.integerOnly && Number.isInteger(number);
        if (trackSequence) {
            const previous = field.series.get(device);
            if (previous) {
                const inOrder = time === undefined || previous.lastTime === undefined || time >= previous.lastTime;
                previous.increasing = previous.increasing && inOrder && number > previous.last;
                previous.unitSteps = previous.unitSteps && inOrder && number - previous.last === 1;
                previous.last = number;
                previous.lastTime = time;
                previous.count++;
            } else {
                field.series.set(device, { count: 1, last: number, lastTime: time, increasing: true, unitSteps: true });
            }
        }
    }
}

export function mergeField(target: FieldAccumulator, source: FieldAccumulator, distinctLimit: number): void {
    target.messages += source.messages;
    target.observations += source.observations;
    source.devices.forEach((device) => target.devices.add(device));
    for (const [type, count] of Object.entries(source.types)) {
        target.types[type] = (target.types[type] || 0) + count;
    }
    for (const [key, count] of source.distinct) {
        if (target.distinct.has(key) || target.distinct.size < distinctLimit) {
            increment(target.distinct, key, count);
        } else {
            target.distinctCapped = true;
        }
    }
    for (const [key, count] of source.strings) {
        if (target.strings.has(key) || target.strings.size < distinctLimit) {
            increment(target.strings, key, count);
        }
    }
    source.formats.forEach((count, format) => increment(target.formats, format, count));
    target.distinctCapped = target.distinctCapped || source.distinctCapped;
    target.stringsTruncated = target.stringsTruncated || source.stringsTruncated;
    target.numericCount += source.numericCount;
    target.minimum = Math.min(target.minimum, source.minimum);
    target.maximum = Math.max(target.maximum, source.maximum);
    target.integerOnly = target.integerOnly && source.integerOnly;
    target.trueCount += source.trueCount;
    source.series.forEach((series, device) => target.series.set(device, { ...series }));
}

const categoryRules: { category: FieldCategory; reason: string; matches: (field: FieldProfile) => boolean }[] = [
    { category: "metadata", reason: "Application property; excluded by default. String header types are inferred, not authoritative.",
        matches: (field) => field.source === "applicationProperty" },
    { category: "metadata", reason: "Counter-like name with a strictly increasing numeric sequence in each observed device stream.",
        matches: (field) => /(?:^|\/)(?:msg_?id|message_?id|seq(?:uence)?(?:_?number)?|counter|totalMessagesSent)$/i.test(field.path) &&
            !!field.numeric && field.numeric.monotonicDevices > 0 && !field.mixedTypes && !field.constant },
    { category: "metadata", reason: "Message timestamp or identifier candidate; review before including.",
        matches: (field) => /(?:^|\/)(?:timestamp|msg_?id|message_?id|lastReportedAt)$/i.test(field.path) },
    { category: "identity", reason: "Identity/version field; review whether it belongs in the model.",
        matches: (field) => /(?:^|\/)(?:serialNumber|firmwareVersion|assetTag|deviceId)$/i.test(field.path) },
    { category: "event", reason: "Rarely true boolean; event suggestion only.",
        matches: (field) => field.observations >= 20 && !field.mixedTypes && field.trueRatio > 0 && field.trueRatio <= 0.05 },
    { category: "state", reason: "Mixed observed types; review the data schema before generation.",
        matches: (field) => field.mixedTypes },
    { category: "state", reason: "Constant in this sample; this does not prove a fixed device constraint.",
        matches: (field) => field.constant },
    { category: "measurement", reason: "Varying numeric telemetry; confirm category and units.",
        matches: (field) => !!field.numeric && field.numeric.count === field.observations },
    { category: "state", reason: "Observed device state; writability cannot be inferred from telemetry.", matches: () => true },
];

export function finishField(field: FieldAccumulator, messages: number, devices: number): FieldProfile {
    const numericTypes = Object.keys(field.types).map((type) => type === "integer" ? "number" : type);
    const sequences = [...field.series.values()];
    const eligible = sequences.filter((series) => series.count >= 3);
    const monotonic = eligible.length === sequences.length && eligible.every((series) => series.increasing) ? eligible.length : 0;
    const formats = [...field.formats].filter(([, count]) => count === field.observations);
    const result: FieldProfile = {
        key: field.key, path: field.path, source: field.source,
        messagesWithField: field.messages, observations: field.observations, messagePresence: messages ? field.messages / messages : 0,
        devicesWithField: field.devices.size, devicePresence: devices ? field.devices.size / devices : 0,
        types: field.types, mixedTypes: new Set(numericTypes).size > 1,
        constant: !field.distinctCapped && field.distinct.size === 1 && !field.types.object && !field.types.array,
        distinctCount: field.distinct.size + (field.distinctCapped ? 1 : 0), distinctCountCapped: field.distinctCapped,
        topValues: [...field.strings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
            .map(([value, count]) => ({ value, count })),
        valuesTruncated: field.stringsTruncated,
        enumCandidate: !field.distinctCapped && field.types.string === field.observations && field.observations >= 20 &&
            field.distinct.size >= 2 && field.distinct.size <= 8 && field.distinct.size / field.observations <= 0.2,
        suggestedCategory: "state", include: true, category: "state", enumConfirmed: false, shared: false, notes: "",
    };
    if (field.numericCount) {
        result.numeric = { count: field.numericCount, minimum: field.minimum, maximum: field.maximum, integerOnly: field.integerOnly,
            monotonicDevices: monotonic, sequenceDevices: monotonic ? eligible.filter((series) => series.unitSteps).length : 0 };
    }
    if (field.types.boolean) {
        result.trueRatio = field.trueCount / field.types.boolean;
    }
    if (formats.length) {
        result.format = formats[0][0];
    }
    return categorizeField(result);
}

export function categorizeField(result: FieldProfile): FieldProfile {
    const rule = categoryRules.find((candidate) => candidate.matches(result));
    result.suggestedCategory = rule.category;
    result.category = rule.category;
    result.include = rule.category !== "metadata";
    result.notes = rule.reason;
    return result;
}

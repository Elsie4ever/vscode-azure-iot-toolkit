// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject, isTelemetryEnvelope, JsonObject } from "../detect";

export interface EnvelopeMapping {
    deviceIdHeaders: string[];
    timeHeaders: string[];
    messageTypeHeaders: string[];
    envelopeHeaders: string[];
    envelopePrefixes: string[];
    acceptedMessageTypes: string[];
}

export const defaultEnvelopeMapping: EnvelopeMapping = {
    deviceIdHeaders: ["cloudEvents_subject", "iothub-connection-device-id", "deviceId"],
    timeHeaders: ["cloudEvents_time", "iothub-enqueuedtime"],
    messageTypeHeaders: ["cloudEvents_type"],
    envelopeHeaders: ["cloudEvents_id", "cloudEvents_time", "cloudEvents_source", "cloudEvents_specversion",
        "cloudEvents_type", "cloudEvents_subject", "cloudEvents_iothubconauthmethod", "cloudEvents_iothubconauthgenid",
        "cloudEvents_datacontenttype", "cloudEvents_dataschema", "iothubconauthmethod", "iothubconauthgenid"],
    envelopePrefixes: ["iothub-"],
    acceptedMessageTypes: ["Telemetry"],
};

export interface TelemetryMessage {
    deviceId?: string;
    time?: string;
    messageType?: string;
    applicationProperties: JsonObject;
    payload: unknown;
}

export function normalizeMessage(value: unknown, mapping: EnvelopeMapping): TelemetryMessage {
    if (!isTelemetryEnvelope(value)) {
        if (isObject(value) && Object.prototype.hasOwnProperty.call(value, "headers") && Object.prototype.hasOwnProperty.call(value, "payload")) {
            throw new Error("Telemetry envelope headers must be a JSON object.");
        }
        return { applicationProperties: {}, payload: value };
    }
    const headers = new Map<string, { key: string; value: string }>();
    for (const [key, header] of Object.entries(value.headers)) {
        if (typeof header !== "string") {
            throw new Error("Telemetry envelope header values must be strings.");
        }
        if (headers.has(key.toLowerCase())) {
            throw new Error("Telemetry envelope headers must be unique ignoring case.");
        }
        headers.set(key.toLowerCase(), { key, value: header });
    }
    const first = (names: string[]) => names.map((name) => headers.get(name.toLowerCase())?.value).find((item) => !!item);
    const excluded = new Set([...mapping.envelopeHeaders, ...mapping.deviceIdHeaders, ...mapping.timeHeaders, ...mapping.messageTypeHeaders]
        .map((key) => key.toLowerCase()));
    const applicationProperties: JsonObject = Object.create(null);
    for (const [lower, header] of headers) {
        if (excluded.has(lower) || mapping.envelopePrefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()))) {
            continue;
        }
        // Keep original header names so stripping a prefix cannot conflate two application properties.
        applicationProperties[header.key] = header.value;
    }
    return { deviceId: first(mapping.deviceIdHeaders), time: first(mapping.timeHeaders), messageType: first(mapping.messageTypeHeaders),
        applicationProperties, payload: value.payload };
}

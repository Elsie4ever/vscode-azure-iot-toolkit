// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { EnvelopeMapping } from "../telemetry/normalize";

export type FieldCategory = "measurement" | "state" | "event" | "metadata" | "identity";
export type JsonType = "null" | "boolean" | "integer" | "number" | "string" | "object" | "array";

export interface FieldProfile {
    key: string;
    path: string;
    source: "payload" | "applicationProperty";
    messagesWithField: number;
    observations: number;
    messagePresence: number;
    devicesWithField: number;
    devicePresence: number;
    types: Partial<Record<JsonType, number>>;
    mixedTypes: boolean;
    constant: boolean;
    distinctCount: number;
    distinctCountCapped: boolean;
    topValues: { value: string; count: number }[];
    valuesTruncated: boolean;
    numeric?: {
        count: number; minimum: number; maximum: number; integerOnly: boolean;
        monotonicDevices: number; sequenceDevices: number;
    };
    trueRatio?: number;
    format?: "date-time" | "date" | "uuid" | "uri";
    enumCandidate: boolean;
    suggestedCategory: FieldCategory;
    include: boolean;
    category: FieldCategory;
    enumConfirmed: boolean;
    shared: boolean;
    notes: string;
}

export interface DeviceProfile {
    deviceId?: string;
    messages: number;
    fields: FieldProfile[];
}

export interface ProfileGroup {
    name: string;
    deviceIds: string[];
    includesUnidentified: boolean;
    messages: number;
    fields: FieldProfile[];
}

export interface TelemetryProfile {
    version: 1;
    source: {
        fileNames: string[];
        messagesRead: number;
        messagesAccepted: number;
        filteredMessages: number;
        invalidPayloads: number;
        unidentifiedMessages: number;
        invalidTimes: number;
        deviceCount: number;
        timeRange?: { start: string; end: string };
        truncated: boolean;
    };
    envelopeMapping: EnvelopeMapping;
    groupSimilarityThreshold: number;
    fields: FieldProfile[];
    devices: DeviceProfile[];
    groups: ProfileGroup[];
    sharedFields: string[];
    warnings: string[];
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

export interface OverviewRow {
    EventKind: string; Observations: number; Entities: number; TypedEntities: number; UntypedEntities: number; EntityTypeIds: string[];
}
export interface FieldReportRow {
    Source: string; Path: string; ObservedType: string; IntegerOnly: boolean; EntityCount: number; EntityCoveragePct: number;
    ObservationCount: number; ObservationCoveragePct: number; DistinctValues: number; MinValue: number | null; MaxValue: number | null; SampleValues: string[];
}
export interface EntityShapeRow {
    Shape: string; EntityCount: number; UntypedEntityCount: number; ObservationCount: number;
    ExistingEntityTypeIds: string[]; SampleUntypedEntities: string[]; SampleTypedEntities: string[]; FieldCount: number;
}
export interface ComponentRow { Source: string; Component: string; EntityCount: number; ObservationCount: number; }
export interface MessageShapeRow {
    EventKind: string; Component: string; MessageShape: string; Messages: number; Entities: number;
    /** Local samples only: a top-level field (such as messageType) whose value labels the message, its value, and the message's leaf paths. */
    Discriminator?: string; MessageType?: string; Paths?: string;
}
export interface FieldDynamicsRow {
    Source: string; Path: string; Transitions: number | null; ChangeRatePct: number | null;
    IncreasingPct: number | null; DecreasingPct: number | null; MedianIntervalSec: number | null; TrueRatioPct: number | null;
    AvgDistinctPerDevice: number; MaxDistinctPerDevice: number; ConstantPerDevice: boolean; ConstantEverywhere: boolean;
    MinLength: number | null; MaxLength: number | null; ArrayItemTypes: string[] | null;
}
export interface DoTables {
    overview: OverviewRow[]; fieldReport: FieldReportRow[]; entityShapes: EntityShapeRow[]; components: ComponentRow[];
    messageShapes: MessageShapeRow[];
    fieldDynamics?: FieldDynamicsRow[];
}
export type FieldClass = "measurement" | "state" | "setting" | "identity" | "metadata" | "counter" |
    "message-metadata" | "duplicate" | "diagnostic" | "unknown";
export const fieldClasses: FieldClass[] = ["measurement", "state", "setting", "identity", "metadata", "counter", "message-metadata",
    "duplicate", "diagnostic", "unknown"];
/**
 * A device type the developer named or grouped. The optional title, description and ID are used as given for its main
 * model; empty means the defaults (the name, Copilot or a standard sentence, and urn:{org}:do:model:{name}:1).
 */
export interface DeviceTypeDecision { name: string; shapes: string[]; title?: string; description?: string; id?: string; }
/** Developer choices made before generation; they apply to the field (or shape) wherever it appears. */
export interface SummaryDecisions {
    version: 1;
    classifications?: { source: string; path: string; class: FieldClass }[];
    /** Device types the developer named or formed from exact shapes (by shape signature); shapes not listed stay separate. */
    deviceTypes?: DeviceTypeDecision[];
    /** Facts the developer knows about a field; generation uses them as given. */
    fieldContext?: { source: string; path: string; unit?: string; description?: string }[];
    /** Free-text instructions for Copilot (for example "add more properties for battery status"). */
    instructions?: string;
    /** Telemetry fields whose null values the developer allows or rules out; without an entry, null is allowed when it was observed. */
    nullable?: { source: string; path: string; allowed: boolean }[];
    /** Telemetry fields modeled as events instead of properties. */
    events?: { source: string; path: string }[];
}
export interface DataSummary extends DoTables {
    decisions?: SummaryDecisions;
    local?: {
        version: 1;
        origin: "samples" | "kusto";
        membershipComplete: boolean;
        files: { name: string; records: number; observations: number; skipped: number; truncated: boolean }[];
        warnings: string[];
        entities: { id: string; typeIds: string[]; observations: number; shape: string }[];
        relatedShapes: { left: string; right: string; overlap: number }[];
        /** Local sample file URIs, used only to re-import with additional samples. */
        sources?: string[];
        /** A field value that names each shape (for example assetType = industrial-pump), used to suggest device type names. */
        shapeLabels?: { Shape: string; Source: string; Path: string; Value: string }[];
        fields: { Source: string; Path: string; types: { [type: string]: number }; constant: boolean; format?: string;
            monotonicEntities: number; counterCandidate: boolean; enumCandidate: boolean; trueRatio?: number; omittedSampleValues: number;
            /** Twin updates that removed the property: in a twin patch null means "remove", not a value. */
            removals?: number;
            /** Evidence per field layout (index into entityShapes) when several layouts send the field, so device types don't mix values. */
            byShape?: { shape: number; distinct: number; min: number | null; max: number | null; samples: string[] }[] }[];
        timeRange?: { start: string; end: string };
        /** Observations read per data kind before sampling (the summary keeps a sample of them). */
        kindTotals?: { [kind: string]: number };
        /** Statistics query results: exact min, max and count per numeric field over all data (and per field layout). */
        exactRanges?: { Source: string; Path: string; Min: number; Max: number; Count: number;
            byShape?: { shape: number; min: number; max: number; count: number }[] }[];
        componentMode: "nested" | "submodels";
    };
}

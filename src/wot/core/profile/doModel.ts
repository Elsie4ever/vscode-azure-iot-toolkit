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
export interface DoTables {
    overview: OverviewRow[]; fieldReport: FieldReportRow[]; entityShapes: EntityShapeRow[]; components: ComponentRow[];
}
export interface DoProfile extends DoTables {
    local?: {
        version: 1;
        origin: "samples" | "kusto";
        membershipComplete: boolean;
        files: { name: string; records: number; observations: number; skipped: number; truncated: boolean }[];
        warnings: string[];
        entities: { id: string; typeIds: string[]; observations: number; shape: string }[];
        relatedShapes: { left: string; right: string; overlap: number }[];
        fields: { Source: string; Path: string; types: { [type: string]: number }; constant: boolean; format?: string;
            monotonicEntities: number; counterCandidate: boolean; enumCandidate: boolean; trueRatio?: number; omittedSampleValues: number }[];
        timeRange?: { start: string; end: string };
        componentMode: "nested";
    };
}

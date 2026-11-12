// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { createHash } from "crypto";
import { isObject, JsonObject } from "../detect";
import { Cancellation, checkCancellation } from "../output";
import { SampleSource, toObservation } from "../samples/observation";
import { DoProfile, DoTables, EntityShapeRow } from "./doModel";
import { jaccard } from "./grouping";
import { kustoDate } from "./kustoDate";

interface Entity { types: Set<string>; observations: number; fields: Map<string, Set<string>>; }
interface Field {
    source: string; path: string; types: Map<string, number>; entities: Set<string>; count: number; integer: boolean;
    values: Set<string>; samples: string[]; min: number | null; max: number | null; numeric: number; trueCount: number;
    format?: string; formatMatches: number; omitted: number;
    sequence: Map<string, { last: number; count: number; increasing: boolean }>;
}
export interface DoProfileOptions { maxRecordsPerFile?: number; relatedThreshold?: number; }

function sorted(values: Iterable<string>): string[] { return [...values].sort(); }
function percent(count: number, total: number): number { return Math.round(1000 * count / total) / 10; }
function observedType(value: unknown): string {
    return value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? "number" :
        typeof value === "boolean" ? "boolean" : kustoDate(value) ? "datetime" : typeof value === "string" ? "string" : "object";
}
function formatOf(value: unknown): string | undefined {
    if (typeof value !== "string") { return; }
    if (/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value) { return "date"; }
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
        kustoDate(value)) { return "date-time"; }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) { return "uuid"; }
    if (/^[a-z][a-z0-9+.-]*:\S+$/i.test(value)) {
        try { new URL(value); return "uri"; } catch (error) { if (!(error instanceof TypeError)) { throw error; } }
    }
}

export function contractTables(profile: DoTables): DoTables {
    return { overview: profile.overview, fieldReport: profile.fieldReport, entityShapes: profile.entityShapes, components: profile.components };
}

export function relatedShapes(shapes: EntityShapeRow[], threshold = 0.8): NonNullable<DoProfile["local"]>["relatedShapes"] {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) { throw new Error("Related-shape threshold must be between 0 and 1."); }
    if (shapes.length > 128) { throw new Error("DO profile exceeds the 128-shape comparison limit."); }
    const result: NonNullable<DoProfile["local"]>["relatedShapes"] = [];
    for (let left = 0; left < shapes.length; left++) {
        for (let right = left + 1; right < shapes.length; right++) {
            const a = shapes[left].Shape; const b = shapes[right].Shape;
            const overlap = jaccard(new Set(a.split("|")), new Set(b.split("|")));
            if (overlap >= threshold) { result.push({ left: a, right: b, overlap }); }
        }
    }
    return result;
}

export async function profileObservations(
    sources: SampleSource[], options: DoProfileOptions = {}, token: Cancellation = { isCancellationRequested: false },
    progress: (records: number) => void = () => undefined,
): Promise<DoProfile> {
    const limit = options.maxRecordsPerFile ?? 1000;
    const threshold = options.relatedThreshold ?? 0.8;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000) { throw new Error("The per-file sample cap must be an integer from 1 to 1000000."); }
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) { throw new Error("Related-shape threshold must be between 0 and 1."); }
    const entities = new Map<string, Entity>();
    const fields = new Map<string, Field>();
    const overview = new Map<string, { count: number; entities: Set<string>; typed: Set<string>; untyped: Set<string>; types: Set<string> }>();
    const totals = new Map<string, { count: number; entities: Set<string> }>();
    const components = new Map<string, { source: string; path: string; entities: Set<string>; count: number }>();
    const files: NonNullable<DoProfile["local"]>["files"] = [];
    const warnings: string[] = [];
    let records = 0;
    let pairs = 0;
    let start = Infinity;
    let end = -Infinity;

    function leaf(entityId: string, entity: Entity, source: string, path: string, node: unknown): void {
        if (path.split("/").pop() === "__t") {
            if (node === "c") {
                const componentPath = path === "__t" ? "(root)" : path.slice(0, -4);
                const key = JSON.stringify([source, componentPath]);
                const component = components.get(key) || { source, path: componentPath, entities: new Set<string>(), count: 0 };
                component.entities.add(entityId); component.count++; components.set(key, component);
            }
            return;
        }
        const key = JSON.stringify([source, path]);
        const type = observedType(node);
        const types = entity.fields.get(key) || new Set<string>();
        if (!entity.fields.has(key) && ++pairs > 50000) { throw new Error("DO sample exceeds the 50000 field/entity-pair limit."); }
        types.add(type); entity.fields.set(key, types);
        let field = fields.get(key);
        if (!field) {
            if (fields.size >= 4096) { throw new Error("DO sample exceeds the 4096-field limit."); }
            field = { source, path, types: new Map(), entities: new Set(), count: 0, integer: true, values: new Set(), samples: [],
                min: null, max: null, numeric: 0, trueCount: 0, formatMatches: 0, omitted: 0, sequence: new Map() };
            fields.set(key, field);
        }
        field.count++; field.entities.add(entityId); field.types.set(type, (field.types.get(type) || 0) + 1);
        field.integer = field.integer && typeof node === "number" && Number.isInteger(node);
        const text = kustoDate(node) || (node === null ? "" : isObject(node) || Array.isArray(node) ? JSON.stringify(node) : String(node));
        const hash = createHash("sha256").update(text).digest("hex");
        if (!field.values.has(hash)) {
            if (field.values.size >= 10000) { throw new Error("DO field exceeds the 10000-distinct-value limit. Use a smaller sample."); }
            field.values.add(hash);
            if (text.length > 4096) { field.omitted++; } else if (field.samples.length < 5) { field.samples.push(text); }
        }
        const format = formatOf(node);
        if (format && (!field.format || field.format === format)) { field.format = format; field.formatMatches++; }
        if (node === true) { field.trueCount++; }
        if (typeof node === "number") {
            field.numeric++;
            field.min = field.min === null ? node : Math.min(field.min, node);
            field.max = field.max === null ? node : Math.max(field.max, node);
            const previous = field.sequence.get(entityId);
            field.sequence.set(entityId, { last: node, count: (previous?.count || 0) + 1,
                increasing: !previous || previous.increasing && node > previous.last });
        }
    }
    function walk(entityId: string, entity: Entity, source: string, root: JsonObject, prefix = "", depth = 1): void {
        for (const [key, value] of Object.entries(root).reverse()) {
            if (!key || key.startsWith("$")) { continue; }
            const path = prefix ? `${prefix}/${key}` : key;
            if (isObject(value) && depth < 3) { walk(entityId, entity, source, value, path, depth + 1); }
            else { leaf(entityId, entity, source, path, value); }
        }
    }
    for (const source of sources) {
        checkCancellation(token);
        const file = { name: source.name.split(/[\\/]/).pop(), records: 0, observations: 0, skipped: 0, truncated: false };
        files.push(file);
        for await (const row of source.records(token)) {
            checkCancellation(token);
            if (file.records === limit) { file.truncated = true; break; }
            if (++records > 100000) { throw new Error("DO sample set exceeds the 100000-record total limit."); }
            file.records++;
            const observation = toObservation(row);
            if (!observation) { file.skipped++; }
            else {
                file.observations++;
                const id = observation.entity_id;
                let entity = entities.get(id);
                if (!entity) {
                    if (entities.size >= 4096) { throw new Error("DO sample exceeds the 4096-entity limit."); }
                    entity = { types: new Set(), observations: 0, fields: new Map() }; entities.set(id, entity);
                }
                entity.observations++;
                if (observation.entity_type_id) { entity.types.add(observation.entity_type_id); }
                const kind = observation.event_kind;
                const row = overview.get(kind) || { count: 0, entities: new Set<string>(), typed: new Set<string>(), untyped: new Set<string>(), types: new Set<string>() };
                row.count++; row.entities.add(id);
                (observation.entity_type_id ? row.typed : row.untyped).add(id);
                if (observation.entity_type_id) { row.types.add(observation.entity_type_id); }
                overview.set(kind, row);
                if (observation.event_time && Number.isFinite(Date.parse(observation.event_time))) {
                    const time = Date.parse(observation.event_time); start = Math.min(start, time); end = Math.max(end, time);
                }
                const value = observation.payload.value;
                const properties = isObject(value) && isObject(value.properties) ? value.properties : {};
                const sections: [string, unknown][] = kind === "lifecycle" ?
                    [["reported", properties.reported], ["desired", properties.desired]] : [[kind, value]];
                for (const [section, root] of sections) {
                    if (!isObject(root)) { continue; }
                    const total = totals.get(section) || { count: 0, entities: new Set<string>() };
                    total.count++; total.entities.add(id); totals.set(section, total);
                    walk(id, entity, section, root);
                }
            }
            if (records % 100 === 0) { progress(records); await new Promise<void>((resolve) => setImmediate(resolve)); }
        }
        if (file.observations < 100) { warnings.push(`${file.name}: fewer than 100 observations; evidence may be incomplete.`); }
        if (file.truncated) { warnings.push(`${file.name}: truncated at ${limit} records; coverage describes only the processed prefix.`); }
        if (file.skipped) { warnings.push(`${file.name}: ${file.skipped} non-telemetry raw envelopes skipped.`); }
    }
    progress(records); checkCancellation(token);
    const shapes = new Map<string, EntityShapeRow & { typed: Set<string>; untyped: Set<string>; typeIds: Set<string> }>();
    const membership: NonNullable<DoProfile["local"]>["entities"] = [];
    for (const [id, entity] of entities) {
        const parts = [...entity.fields].map(([key, types]) => {
            const [source, path]: string[] = JSON.parse(key);
            return `${source}:${path}:${sorted(types).join("+")}`;
        }).sort();
        const signature = parts.join("|");
        membership.push({ id, typeIds: sorted(entity.types), observations: entity.observations, shape: signature });
        if (entity.observations < 5) { warnings.push("An entity has fewer than 5 observations; its shape may be incomplete."); }
        if (entity.types.size > 1) { warnings.push("An entity has conflicting existing type IDs; do not assign a type without review."); }
        if (!parts.length) { continue; }
        const shape = shapes.get(signature) || { Shape: signature, EntityCount: 0, UntypedEntityCount: 0, ObservationCount: 0,
            ExistingEntityTypeIds: [], SampleUntypedEntities: [], SampleTypedEntities: [], FieldCount: parts.length,
            typed: new Set<string>(), untyped: new Set<string>(), typeIds: new Set<string>() };
        shape.EntityCount++; shape.ObservationCount += entity.observations;
        (entity.types.size ? shape.typed : shape.untyped).add(id);
        entity.types.forEach((type) => shape.typeIds.add(type)); shapes.set(signature, shape);
    }
    const entityShapes = [...shapes.values()].map(({ typed, untyped, typeIds, ...shape }) => ({
        ...shape, UntypedEntityCount: untyped.size, ExistingEntityTypeIds: sorted(typeIds),
        SampleUntypedEntities: sorted(untyped).slice(0, 5), SampleTypedEntities: sorted(typed).slice(0, 5),
    })).sort((a, b) => b.EntityCount - a.EntityCount);
    const related = relatedShapes(entityShapes, threshold);
    const orderedFields = [...fields.values()].sort((a, b) => a.source < b.source ? -1 : a.source > b.source ? 1 :
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    if (orderedFields.some((field) => field.types.size > 1)) { warnings.push("Observed field type conflicts require review."); }
    if (orderedFields.some((field) => field.omitted)) { warnings.push("Sample values longer than 4096 characters were omitted; distinct counts remain exact."); }
    if (overview.size === 1) {
        if (overview.has("lifecycle")) { warnings.push("Only twin data is present; no measurement telemetry was observed."); }
        else if (overview.has("measurement")) { warnings.push("Only measurement telemetry is present; no twin data was observed."); }
    }
    if (!orderedFields.some((field) => !/(?:^|\/)(?:msg_?id|msgCount|totalMessagesSent|chargeCycles|timestamp|lastReportedAt)$/i.test(field.path))) {
        warnings.push("No device data fields were found; the payload may contain only message metadata.");
    }
    if (!entities.size) { warnings.push("No DO Observations with entity identity were imported."); }
    return {
        overview: [...overview].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([kind, row]) => ({
            EventKind: kind, Observations: row.count, Entities: row.entities.size, TypedEntities: row.typed.size,
            UntypedEntities: row.untyped.size, EntityTypeIds: sorted(row.types),
        })),
        fieldReport: orderedFields.map((field) => ({
            Source: field.source, Path: field.path, ObservedType: sorted(field.types.keys()).join(" | "), IntegerOnly: field.integer,
            EntityCount: field.entities.size, EntityCoveragePct: percent(field.entities.size, totals.get(field.source).entities.size),
            ObservationCount: field.count, ObservationCoveragePct: percent(field.count, totals.get(field.source).count),
            DistinctValues: field.values.size, MinValue: field.min, MaxValue: field.max, SampleValues: field.samples,
        })),
        entityShapes,
        components: [...components.values()].sort((a, b) => `${a.source}:${a.path}`.localeCompare(`${b.source}:${b.path}`)).map((component) => ({
            Source: component.source, Component: component.path, EntityCount: component.entities.size, ObservationCount: component.count,
        })),
        local: { version: 1, origin: "samples", membershipComplete: !files.some((file) => file.truncated),
            componentMode: "nested", files, warnings: [...new Set(warnings)],
            entities: membership, relatedShapes: related, fields: orderedFields.map((field) => {
                const monotonic = [...field.sequence.values()].filter((series) => series.count >= 3 && series.increasing).length;
                return { Source: field.source, Path: field.path, types: Object.fromEntries(field.types), constant: field.values.size === 1,
                    ...(field.format && field.formatMatches === field.count ? { format: field.format } : {}),
                    monotonicEntities: monotonic, counterCandidate: monotonic > 0 &&
                        /(?:^|\/)(?:msg_?id|msgCount|totalMessagesSent|chargeCycles)$/i.test(field.path),
                    enumCandidate: field.types.size === 1 && field.types.has("string") && field.values.size >= 2 &&
                        field.values.size <= 8 && field.count >= 20 && field.values.size / field.count <= 0.2,
                    ...(field.types.has("boolean") ? { trueRatio: field.trueCount / field.types.get("boolean") } : {}),
                    omittedSampleValues: field.omitted };
            }), ...(Number.isFinite(start) ? { timeRange: { start: new Date(start).toISOString(), end: new Date(end).toISOString() } } : {}) },
    };
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { createHash } from "crypto";
import { isObject, JsonObject } from "../detect";
import { Cancellation, checkCancellation } from "../output";
import { DoObservation, SampleSource, toObservation } from "../samples/observation";
import { DataSummary, DoTables, EntityShapeRow, FieldDynamicsRow } from "./model";
import { shapeTokens, splitShape } from "./shape";
import { jaccard } from "./similarity";
import { kustoDate } from "./kustoDate";

interface Entity { types: Set<string>; observations: number; fields: Map<string, Set<string>>; }
interface Field {
    source: string; path: string; types: Map<string, number>; entities: Set<string>; count: number; integer: boolean;
    values: Set<string>; samples: string[]; min: number | null; max: number | null; numeric: number; trueCount: number;
    format?: string; formatMatches: number; omitted: number;
    /** Per device: distinct values and the order they changed in, plus that device's own range and first samples. */
    dynamics: Map<string, { values: Set<string>; steps: { hash: string; time: number | null; number: number | null; numeric: boolean }[];
        min: number | null; max: number | null; samples: string[] }>;
    minLength: number | null; maxLength: number | null; arrayTypes: Set<string>; scalarCount: number; booleanCount: number;
    capped: boolean;
}
/**
 * maxRecordsPerFile caps how many records are read per file (a safety limit); maxObservationsPerDevice keeps a fair share
 * per device, data kind and component so rare devices later in a file are still represented.
 */
export interface DataSummaryOptions { maxRecordsPerFile?: number; maxObservationsPerDevice?: number; relatedThreshold?: number; }
export const defaultMaxRecordsPerFile = 100000;
export const defaultMaxObservationsPerDevice = 100;
const distinctLimit = 10000;
/** Top-level fields whose value labels the message type (for example messageType). */
const discriminatorName = /^(?:message|msg|event|record|payload|data)[_-]?type$/i;
/** Top-level text fields that may name the kind of device (for example assetType, deviceType, model). */
const labelName = /(?:type|kind|model|category|class)$/i;
/** Type fields whose different values split devices that send the same fields (for example assetType = pump or compressor). */
const splitName = /(?:type|kind)$/i;
const labelValue = /^[\w .:/+-]{1,64}$/;
/** In a twin patch, null removes the property; it is not a value. */
const twinSources = new Set(["reported", "desired"]);

function sorted(values: Iterable<string>): string[] { return [...values].sort(); }
function percent(count: number, total: number): number { return Math.round(1000 * count / total) / 10; }
function observedType(value: unknown): string {
    return value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? "number" :
        typeof value === "boolean" ? "boolean" : kustoDate(value) ? "datetime" : typeof value === "string" ? "string" : "object";
}
function dateMilliseconds(value: unknown): number | null {
    const date = kustoDate(value);
    return date ? Date.parse(date.slice(0, 19) + "Z") + Number("0." + date.slice(20, -1)) * 1000 : null;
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

export function contractTables(summary: DoTables): DoTables {
    return { overview: summary.overview, fieldReport: summary.fieldReport, entityShapes: summary.entityShapes,
        components: summary.components, messageShapes: summary.messageShapes,
        ...(summary.fieldDynamics ? { fieldDynamics: summary.fieldDynamics } : {}) };
}

function dynamicsOf(field: Field): FieldDynamicsRow {
    let transitions = 0; let changes = 0; let ups = 0; let downs = 0;
    const intervals: number[] = [];
    const distinct: number[] = [];
    for (const series of field.dynamics.values()) {
        distinct.push(series.values.size);
        series.steps.sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity));
        for (let index = 1; index < series.steps.length; index++) {
            const previous = series.steps[index - 1]; const step = series.steps[index];
            transitions++;
            if (step.hash !== previous.hash) { changes++; }
            if (step.number !== null && previous.number !== null) {
                if (step.number > previous.number) { ups++; }
                if (step.number < previous.number) { downs++; }
            }
            if (step.time !== null && previous.time !== null) { intervals.push((step.time - previous.time) / 1000); }
        }
    }
    intervals.sort((a, b) => a - b);
    const middle = Math.floor(intervals.length / 2);
    const median = intervals.length ? intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2 : null;
    const maxDistinct = Math.max(...distinct);
    return { Source: field.source, Path: field.path, Transitions: field.scalarCount ? transitions : null,
        ChangeRatePct: transitions ? percent(changes, transitions) : null,
        IncreasingPct: ups + downs ? percent(ups, ups + downs) : null,
        DecreasingPct: ups + downs ? percent(downs, ups + downs) : null,
        MedianIntervalSec: median === null ? null : Math.round(median * 10) / 10,
        TrueRatioPct: field.booleanCount ? percent(field.trueCount, field.booleanCount) : null,
        AvgDistinctPerDevice: Math.round(100 * distinct.reduce((sum, value) => sum + value, 0) / distinct.length) / 100,
        MaxDistinctPerDevice: maxDistinct, ConstantPerDevice: maxDistinct === 1 && field.values.size > 1,
        ConstantEverywhere: field.values.size === 1, MinLength: field.minLength, MaxLength: field.maxLength,
        ArrayItemTypes: field.arrayTypes.size ? sorted(field.arrayTypes) : null };
}

export function relatedShapes(shapes: EntityShapeRow[], threshold = 0.8): NonNullable<DataSummary["local"]>["relatedShapes"] {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) { throw new Error("Related-shape threshold must be between 0 and 1."); }
    if (shapes.length > 128) { throw new Error("device data summary exceeds the 128-shape comparison limit."); }
    const result: NonNullable<DataSummary["local"]>["relatedShapes"] = [];
    for (let left = 0; left < shapes.length; left++) {
        for (let right = left + 1; right < shapes.length; right++) {
            const a = shapes[left].Shape; const b = shapes[right].Shape;
            const overlap = jaccard(new Set(shapeTokens(a)), new Set(shapeTokens(b)));
            if (overlap >= threshold) { result.push({ left: a, right: b, overlap }); }
        }
    }
    return result;
}

/** Lexicographic comparison of score tuples: true when `a` ranks above `b`. */
function better(a: number[], b: number[]): boolean {
    for (let index = 0; index < a.length; index++) {
        if (a[index] !== b[index]) { return a[index] > b[index]; }
    }
    return false;
}

/**
 * Picks a text field whose value is fixed per device and identical within each shape (for example assetType), preferring
 * one that gives every shape a different value, to suggest device type names.
 */
function labelShapes(labels: Map<string, Map<string, { value: string; constant: boolean }>>, shapeOf: Map<string, string>, preferred?: string):
    NonNullable<NonNullable<DataSummary["local"]>["shapeLabels"]> {
    let best: { source: string; path: string; perShape: Map<string, string>; score: number[] } | undefined;
    for (const [key, byEntity] of labels) {
        const [source, path]: string[] = JSON.parse(key);
        const perShape = new Map<string, Set<string>>();
        let usable = true;
        for (const [entityId, entry] of byEntity) {
            const shape = shapeOf.get(entityId);
            if (!entry.constant || !labelValue.test(entry.value)) { usable = false; break; }
            if (shape) { (perShape.get(shape) || perShape.set(shape, new Set()).get(shape)).add(entry.value); }
        }
        if (!usable || !perShape.size || [...perShape.values()].some((values) => values.size !== 1)) { continue; }
        const values = new Map([...perShape].map(([shape, set]) => [shape, [...set][0]]));
        const distinct = new Set(values.values()).size;
        const score = [key === preferred ? 1 : 0, distinct === values.size ? 1 : 0, distinct, values.size,
            /type$/i.test(path) ? 2 : /kind$/i.test(path) ? 1 : 0, source === "measurement" ? 1 : 0];
        if (!best || better(score, best.score)) { best = { source, path, perShape: values, score }; }
    }
    return best ? [...best.perShape].map(([shape, value]) => ({ Shape: shape, Source: best.source, Path: best.path, Value: value })) : [];
}

/**
 * A type field (for example assetType) whose fixed per-device values differ between devices that send exactly the same
 * fields. Those field layouts are split by the value, so a pump and a compressor with the same fields become two device
 * types. Undefined when no layout needs splitting.
 */
function splitField(labels: Map<string, Map<string, { value: string; constant: boolean }>>, layouts: Map<string, string>):
    { key: string; source: string; path: string; layouts: Set<string> } | undefined {
    let best: { key: string; source: string; path: string; layouts: Set<string>; score: number[] } | undefined;
    for (const [key, byEntity] of labels) {
        const [source, path]: string[] = JSON.parse(key);
        const entries = [...byEntity.values()];
        if (!splitName.test(path) || discriminatorName.test(path) || entries.some((entry) => !entry.constant || !labelValue.test(entry.value))) { continue; }
        const distinct = new Set(entries.map((entry) => entry.value)).size;
        if (distinct < 2 || distinct > 64) { continue; }
        const perLayout = new Map<string, Set<string>>();
        for (const [entityId, entry] of byEntity) {
            const layout = layouts.get(entityId);
            if (layout) { (perLayout.get(layout) || perLayout.set(layout, new Set()).get(layout)).add(entry.value); }
        }
        const split = new Set([...perLayout].filter(([, values]) => values.size > 1).map(([layout]) => layout));
        if (!split.size) { continue; }
        const score = [/type$/i.test(path) ? 1 : 0, source === "measurement" ? 1 : 0, split.size];
        if (!best || better(score, best.score)) { best = { key, source, path, layouts: split, score }; }
    }
    return best;
}

export async function summarizeObservations(
    sources: SampleSource[], options: DataSummaryOptions = {}, token: Cancellation = { isCancellationRequested: false },
    progress: (records: number) => void = () => undefined,
): Promise<DataSummary> {
    const limit = options.maxRecordsPerFile ?? defaultMaxRecordsPerFile;
    const perDevice = options.maxObservationsPerDevice ?? defaultMaxObservationsPerDevice;
    const threshold = options.relatedThreshold ?? 0.8;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000) { throw new Error("The per-file sample cap must be an integer from 1 to 1000000."); }
    if (!Number.isSafeInteger(perDevice) || perDevice < 1 || perDevice > 100000) { throw new Error("The per-device sample cap must be an integer from 1 to 100000."); }
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) { throw new Error("Related-shape threshold must be between 0 and 1."); }
    const entities = new Map<string, Entity>();
    const fields = new Map<string, Field>();
    const overview = new Map<string, { count: number; entities: Set<string>; typed: Set<string>; untyped: Set<string>; types: Set<string> }>();
    const totals = new Map<string, { count: number; entities: Set<string> }>();
    const components = new Map<string, { source: string; path: string; entities: Set<string>; count: number }>();
    const messageShapes = new Map<string, { kind: string; component: string; shape: string; count: number; entities: Set<string>;
        discriminator?: string; type?: string; paths?: string }>();
    const labels = new Map<string, Map<string, { value: string; constant: boolean }>>();
    const removals = new Map<string, number>();
    const kept = new Map<string, number>();
    const files: NonNullable<DataSummary["local"]>["files"] = [];
    const warnings: string[] = [];
    let records = 0;
    let observed = 0;
    let balanced = 0;
    let hubIdentity = 0;
    const kindTotals: { [kind: string]: number } = {};
    let pairs = 0;
    let dynamicsValues = 0;
    let start = Infinity;
    let end = -Infinity;

    function leaf(entityId: string, entity: Entity, source: string, path: string, node: unknown, time: number | null): void {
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
        if (node === null && twinSources.has(source)) { removals.set(key, (removals.get(key) || 0) + 1); return; }
        const type = observedType(node);
        const types = entity.fields.get(key) || new Set<string>();
        if (!entity.fields.has(key) && ++pairs > 50000) { throw new Error("DO sample exceeds the 50000 field/entity-pair limit."); }
        types.add(type); entity.fields.set(key, types);
        let field = fields.get(key);
        if (!field) {
            if (fields.size >= 4096) { throw new Error("DO sample exceeds the 4096-field limit."); }
            field = { source, path, types: new Map(), entities: new Set(), count: 0, integer: true, values: new Set(), samples: [],
                min: null, max: null, numeric: 0, trueCount: 0, formatMatches: 0, omitted: 0,
                dynamics: new Map(), minLength: null, maxLength: null, arrayTypes: new Set(), scalarCount: 0, booleanCount: 0, capped: false };
            fields.set(key, field);
        }
        if ((source === "measurement" || source === "reported") && !path.includes("/") && labelName.test(path) && typeof node === "string") {
            const byEntity = labels.get(key) || new Map<string, { value: string; constant: boolean }>();
            const previous = byEntity.get(entityId);
            if (!previous) { byEntity.set(entityId, { value: node, constant: true }); } else if (previous.value !== node) { previous.constant = false; }
            labels.set(key, byEntity);
        }
        field.count++; field.entities.add(entityId); field.types.set(type, (field.types.get(type) || 0) + 1);
        // A null reading does not make an integer field fractional.
        if (node !== null) { field.integer = field.integer && typeof node === "number" && Number.isInteger(node); }
        const text = kustoDate(node) || (node === null ? "" : isObject(node) || Array.isArray(node) ? JSON.stringify(node) : String(node));
        const hash = createHash("sha256").update(text).digest("hex");
        if (++dynamicsValues > 1000000) { throw new Error("DO sample exceeds the 1000000 field-value dynamics limit. Use a smaller sample."); }
        const series = field.dynamics.get(entityId) || { values: new Set<string>(), steps: [], min: null, max: null, samples: [] };
        if (!series.values.has(hash) && series.samples.length < 5 && text.length <= 4096) { series.samples.push(text); }
        series.values.add(hash);
        if (typeof node === "number") {
            series.min = series.min === null ? node : Math.min(series.min, node);
            series.max = series.max === null ? node : Math.max(series.max, node);
        }
        if (!isObject(node) && !Array.isArray(node)) {
            field.scalarCount++;
            series.steps.push({ hash, time, numeric: typeof node === "number",
                number: typeof node === "number" ? node : type === "datetime" ? dateMilliseconds(node) / 1000 : null });
        }
        field.dynamics.set(entityId, series);
        if (type === "boolean") { field.booleanCount++; }
        if (type === "string") {
            const length = [...String(node)].length;
            field.minLength = field.minLength === null ? length : Math.min(field.minLength, length);
            field.maxLength = field.maxLength === null ? length : Math.max(field.maxLength, length);
        }
        if (Array.isArray(node)) {
            for (const item of node) {
                const itemType = observedType(item);
                field.arrayTypes.add(itemType === "number" ? Number.isInteger(item) ? "long" : "real" :
                    itemType === "boolean" ? "bool" : itemType === "object" ? "dictionary" : itemType);
            }
        }
        if (!field.values.has(hash)) {
            // Beyond the limit the count becomes a lower bound instead of failing the whole import.
            if (field.values.size >= distinctLimit) { field.capped = true; }
            else {
                field.values.add(hash);
                if (text.length > 4096) { field.omitted++; } else if (field.samples.length < 5) { field.samples.push(text); }
            }
        }
        const format = formatOf(node);
        if (format && (!field.format || field.format === format)) { field.format = format; field.formatMatches++; }
        if (node === true) { field.trueCount++; }
        if (typeof node === "number") {
            field.numeric++;
            field.min = field.min === null ? node : Math.min(field.min, node);
            field.max = field.max === null ? node : Math.max(field.max, node);
        }
    }
    function admit(entityId: string, kind: string, component: string): boolean {
        const key = JSON.stringify([entityId, kind, component]);
        const used = kept.get(key) || 0;
        if (used >= perDevice) { return false; }
        kept.set(key, used + 1);
        return true;
    }
    /** True when an observation carries a field this device has not shown yet (for example a one-off twin update), so shapes stay complete. */
    function addsFields(observation: DoObservation): boolean {
        const entity = entities.get(observation.entity_id);
        if (!entity) { return true; }
        const visit = (source: string, root: JsonObject, prefix = "", depth = 1): boolean => {
            for (const [key, value] of Object.entries(root)) {
                if (!key || key.startsWith("$")) { continue; }
                const path = prefix ? `${prefix}/${key}` : key;
                if (isObject(value) && depth < 3) { if (visit(source, value, path, depth + 1)) { return true; } }
                else if (key !== "__t" && !(value === null && twinSources.has(source)) && !entity.fields.has(JSON.stringify([source, path]))) { return true; }
            }
            return false;
        };
        const value = observation.payload.value;
        const properties = isObject(value) && isObject(value.properties) ? value.properties : {};
        const sections: [string, unknown][] = observation.event_kind === "lifecycle" ? [["reported", properties.reported], ["desired", properties.desired]] :
            [[observation.event_kind, observation.component ? { [observation.component]: value } : value]];
        return sections.some(([section, root]) => isObject(root) && visit(section, root));
    }
    /** Leaf paths of a message (same nesting rules as field paths), used to tell labelled message types apart. */
    function leafPaths(root: JsonObject, prefix = "", depth = 1, into: string[] = []): string[] {
        for (const [key, value] of Object.entries(root)) {
            if (!key || key.startsWith("$")) { continue; }
            const path = prefix ? `${prefix}/${key}` : key;
            if (isObject(value) && depth < 3) { leafPaths(value, path, depth + 1, into); } else { into.push(path); }
        }
        return into;
    }
    function walk(entityId: string, entity: Entity, source: string, root: JsonObject, time: number | null, prefix = "", depth = 1): void {
        for (const [key, value] of Object.entries(root).reverse()) {
            if (!key || key.startsWith("$")) { continue; }
            const path = prefix ? `${prefix}/${key}` : key;
            if (isObject(value) && depth < 3) { walk(entityId, entity, source, value, time, path, depth + 1); }
            else { leaf(entityId, entity, source, path, value, time); }
        }
    }
    for (const source of sources) {
        checkCancellation(token);
        const file = { name: source.name.split(/[\\/]/).pop(), records: 0, observations: 0, skipped: 0, truncated: false };
        files.push(file);
        for await (const row of source.records(token)) {
            checkCancellation(token);
            if (file.records === limit) { file.truncated = true; break; }
            records++;
            file.records++;
            const observation = toObservation(row);
            if (observation) { kindTotals[observation.event_kind] = (kindTotals[observation.event_kind] || 0) + 1; }
            if (!observation) { file.skipped++; }
            else if (!admit(observation.entity_id, observation.event_kind, observation.component || "") && !addsFields(observation)) { balanced++; }
            else {
                if (++observed > 100000) { throw new Error("DO sample set exceeds the 100000-observation total limit."); }
                if (observation.identity === "iothub") { hubIdentity++; }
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
                const messageRoot = kind === "lifecycle" ? properties.reported : value;
                if (isObject(messageRoot)) {
                    const shape = sorted(Object.keys(messageRoot).filter((key) => !key.startsWith("$"))).join("|");
                    const component = observation.component || "";
                    const label = kind === "lifecycle" ? undefined : Object.keys(messageRoot).find((name) => discriminatorName.test(name) &&
                        typeof messageRoot[name] === "string" && messageRoot[name] && String(messageRoot[name]).length <= 64);
                    const typed = label && messageShapes.size < 1000 ? { discriminator: label, type: String(messageRoot[label]),
                        paths: sorted(leafPaths(messageRoot)).join("|") } : undefined;
                    const key = JSON.stringify([kind, component, shape, typed?.type ?? null, typed?.paths ?? null]);
                    const message = messageShapes.get(key) || { kind, component, shape, count: 0, entities: new Set<string>(), ...typed };
                    message.count++; message.entities.add(id); messageShapes.set(key, message);
                }
                const sections: [string, unknown][] = kind === "lifecycle" ?
                    [["reported", properties.reported], ["desired", properties.desired]] :
                    [[kind, observation.component ? { [observation.component]: value } : value]];
                for (const [section, root] of sections) {
                    if (!isObject(root)) { continue; }
                    const total = totals.get(section) || { count: 0, entities: new Set<string>() };
                    total.count++; total.entities.add(id); totals.set(section, total);
                    if (observation.component) {
                        const key = JSON.stringify([section, observation.component]);
                        const component = components.get(key) || { source: section, path: observation.component, entities: new Set<string>(), count: 0 };
                        component.entities.add(id); component.count++; components.set(key, component);
                    }
                    walk(id, entity, section, root, dateMilliseconds(observation.event_time));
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
    const membership: NonNullable<DataSummary["local"]>["entities"] = [];
    const layouts = new Map<string, string>();
    for (const [id, entity] of entities) {
        layouts.set(id, [...entity.fields].map(([key, types]) => {
            const [source, path]: string[] = JSON.parse(key);
            // A field that is sometimes null is still the same field, so null alone never makes a different layout.
            const values = sorted(types).filter((type) => type !== "null");
            return `${source}:${path}:${(values.length ? values : ["null"]).join("+")}`;
        }).sort().join("|"));
    }
    const split = splitField(labels, layouts);
    for (const [id, entity] of entities) {
        const layout = layouts.get(id);
        const value = split?.layouts.has(layout) ? labels.get(split.key)?.get(id)?.value : undefined;
        const signature = value === undefined ? layout : splitShape(layout, { source: split.source, path: split.path, value });
        const fieldCount = entity.fields.size;
        membership.push({ id, typeIds: sorted(entity.types), observations: entity.observations, shape: signature });
        if (entity.observations < 5) { warnings.push("An entity has fewer than 5 observations; its shape may be incomplete."); }
        if (entity.types.size > 1) { warnings.push("An entity has conflicting existing type IDs; do not assign a type without review."); }
        if (!fieldCount) { continue; }
        const shape = shapes.get(signature) || { Shape: signature, EntityCount: 0, UntypedEntityCount: 0, ObservationCount: 0,
            ExistingEntityTypeIds: [], SampleUntypedEntities: [], SampleTypedEntities: [], FieldCount: fieldCount,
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
    if (orderedFields.some((field) => [...field.types.keys()].filter((type) => type !== "null").length > 1)) { warnings.push("Observed field type conflicts require review."); }
    if (orderedFields.some((field) => field.omitted)) { warnings.push("Sample values longer than 4096 characters were omitted; distinct counts remain exact."); }
    if (overview.size === 1) {
        if (overview.has("lifecycle")) { warnings.push("Only twin data is present; no measurement telemetry was observed."); }
        else if (overview.has("measurement")) { warnings.push("Only measurement telemetry is present; no twin data was observed."); }
    }
    if (!orderedFields.some((field) => !/(?:^|\/)(?:msg_?id|msgCount|totalMessagesSent|chargeCycles|timestamp|lastReportedAt)$/i.test(field.path))) {
        warnings.push("No device data fields were found; the payload may contain only message metadata.");
    }
    if (!entities.size) { warnings.push("No DO Observations with entity identity were imported."); }
    if (hubIdentity) {
        warnings.push(`${hubIdentity} observations had an empty entity_id; their IoT Hub device ID (CloudEvents subject) was used to identify the device.`);
    }
    if (balanced) {
        warnings.push(`${balanced} observations beyond ${perDevice} per device, data kind and component were skipped so every device is represented ` +
            "(observations that add a new field for a device are always kept).");
    }
    if (orderedFields.some((field) => field.capped)) {
        warnings.push(`Some fields have more than ${distinctLimit} distinct values; their distinct counts and dynamics are lower bounds.`);
    }
    const shapeLabels = labelShapes(labels, new Map(membership.map((member) => [member.id, member.shape])), split?.key);
    if (split) {
        warnings.push(`Devices that send the same fields but report different ${split.path} values were kept apart as separate device types. ` +
            "Merge them in Device types if they are the same kind of device.");
    }
    const removedOnly = [...removals.keys()].filter((key) => {
        const [source, path]: string[] = JSON.parse(key);
        return !fields.has(key) && ![...fields.values()].some((field) => field.source === source && field.path.startsWith(path + "/"));
    });
    if (removedOnly.length) {
        warnings.push(`${removedOnly.length} twin ${removedOnly.length === 1 ? "property was" : "properties were"} only seen being removed (set to null); ` +
            "their type is unknown, so they are not in the summary.");
    }
    const shapeIndex = new Map(entityShapes.map((row, index) => [row.Shape, index]));
    const entityShape = new Map(membership.map((member) => [member.id, shapeIndex.get(member.shape)]));
    /** Evidence per field layout, only for fields several layouts send (otherwise the field report already is that layout's evidence). */
    const byShape = (field: Field): NonNullable<NonNullable<DataSummary["local"]>["fields"][number]["byShape"]> | undefined => {
        const stats = new Map<number, { values: Set<string>; min: number | null; max: number | null; samples: string[] }>();
        for (const [id, series] of [...field.dynamics].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
            const index = entityShape.get(id);
            if (index === undefined) { continue; }
            const shape = stats.get(index) || { values: new Set<string>(), min: null, max: null, samples: [] };
            series.values.forEach((hash) => shape.values.add(hash));
            if (series.min !== null) { shape.min = shape.min === null ? series.min : Math.min(shape.min, series.min); }
            if (series.max !== null) { shape.max = shape.max === null ? series.max : Math.max(shape.max, series.max); }
            for (const sample of series.samples) { if (shape.samples.length < 5 && !shape.samples.includes(sample)) { shape.samples.push(sample); } }
            stats.set(index, shape);
        }
        return stats.size > 1 ? [...stats].sort(([a], [b]) => a - b).map(([shape, item]) =>
            ({ shape, distinct: item.values.size, min: item.min, max: item.max, samples: item.samples })) : undefined;
    };
    return {
        overview: [...overview].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([kind, row]) => ({
            EventKind: kind, Observations: row.count, Entities: row.entities.size, TypedEntities: row.typed.size,
            UntypedEntities: row.untyped.size, EntityTypeIds: sorted(row.types),
        })),
        fieldReport: orderedFields.map((field) => ({
            Source: field.source, Path: field.path, ObservedType: sorted(field.types.keys()).join(" | "), IntegerOnly: field.integer && field.numeric > 0,
            EntityCount: field.entities.size, EntityCoveragePct: percent(field.entities.size, totals.get(field.source).entities.size),
            ObservationCount: field.count, ObservationCoveragePct: percent(field.count, totals.get(field.source).count),
            DistinctValues: field.values.size, MinValue: field.min, MaxValue: field.max, SampleValues: field.samples,
        })),
        entityShapes,
        messageShapes: [...messageShapes.values()].sort((a, b) => a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : b.count - a.count).map((message) => ({
            EventKind: message.kind, Component: message.component, MessageShape: message.shape, Messages: message.count, Entities: message.entities.size,
            ...(message.type ? { Discriminator: message.discriminator, MessageType: message.type, Paths: message.paths } : {}),
        })),
        fieldDynamics: orderedFields.map(dynamicsOf),
        components: [...components.values()].sort((a, b) => `${a.source}:${a.path}`.localeCompare(`${b.source}:${b.path}`)).map((component) => ({
            Source: component.source, Component: component.path, EntityCount: component.entities.size, ObservationCount: component.count,
        })),
        local: { version: 1, origin: "samples", membershipComplete: !files.some((file) => file.truncated),
            componentMode: "submodels", files, kindTotals, warnings: [...new Set(warnings)], ...(shapeLabels.length ? { shapeLabels } : {}),
            entities: membership, relatedShapes: related, fields: orderedFields.map((field) => {
                const monotonic = [...field.dynamics.values()].filter((series) => {
                    const numeric = series.steps.filter((step) => step.numeric);
                    return numeric.length >= 3 && numeric.every((step, index) =>
                        step.time !== null && (!index || step.number > numeric[index - 1].number));
                }).length;
                const perShape = byShape(field);
                return { Source: field.source, Path: field.path, types: Object.fromEntries(field.types), constant: field.values.size === 1,
                    ...(field.format && field.formatMatches === field.count ? { format: field.format } : {}),
                    monotonicEntities: monotonic, counterCandidate: monotonic > 0 &&
                        /(?:^|\/)(?:msg_?id|msgCount|totalMessagesSent|chargeCycles)$/i.test(field.path),
                    enumCandidate: field.types.size === 1 && field.types.has("string") && field.values.size >= 2 &&
                        field.values.size <= 8 && field.count >= 20 && field.values.size / field.count <= 0.2,
                    ...(field.types.has("boolean") ? { trueRatio: field.trueCount / field.types.get("boolean") } : {}),
                    omittedSampleValues: field.omitted, ...(perShape ? { byShape: perShape } : {}),
                    ...(removals.get(JSON.stringify([field.source, field.path])) ? { removals: removals.get(JSON.stringify([field.source, field.path])) } : {}) };
            }), ...(Number.isFinite(start) ? { timeRange: { start: new Date(start).toISOString(), end: new Date(end).toISOString() } } : {}) },
    };
}

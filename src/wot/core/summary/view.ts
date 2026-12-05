// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { FieldTarget, isPlaced } from "./target";
import { DataSummary, FieldClass, fieldClasses } from "./model";
import { allowsNull, defaultModelId, developerClass, developerContext, deviceTypeGroups, isEvent, modelFileStem, observedNull, ruleClass,
    samplesShared } from "./rules";
import { CoverageCheck, coverageChecks } from "./checks";
import { instructionsMaxLength } from "./decisions";
import { exactRange } from "./exact";
import { shapeSplit, shapeTokens } from "./shape";
import { jaccard } from "./similarity";

/** A field's place in the draft model, or why it was left out. */
export type SummaryViewPreview = { deviceType: string } &
    ({ file: string; pointer: string; property?: unknown; excluded?: undefined } | { excluded: string; file?: undefined; pointer?: undefined; property?: undefined });
export interface SummaryViewField {
    /** Twin fields are keyed and edited by their reported source when the device also reports them (the desired one is merged in). */
    key: string; source: string; sourceLabel: string; path: string; component: string; name: string; type: string;
    devices: number; deviceCoveragePct: number; observations: number; messageCoveragePct: number; distinct: number;
    min: number | null; max: number | null; samples: string[]; behavior: string[];
    ruleClass: FieldClass; decidedClass?: FieldClass; class: FieldClass; rows: string[];
    /** False when the field is left out of the model (message metadata, or the developer's choice). */
    included: boolean;
    /** Twin only: the cloud can set it (it appears in desired properties), so the property is writable. */
    writable?: boolean;
    unit?: string; description?: string; previews: SummaryViewPreview[]; messages: number[];
    /** Range and samples per device type, when several device types send the field (the totals above mix them). */
    byType?: { deviceType: string; min: number | null; max: number | null; samples: string[]; exactMin?: number; exactMax?: number }[];
    /** Range over all data in the window, from the imported statistics query. */
    exact?: { min: number; max: number; count: number };
    /** Device types that send the field. */
    deviceTypes: string[];
    /** Property or event in the Thing Model; only telemetry fields can be events. */
    kind: "property" | "event"; canBeEvent: boolean;
    /** Telemetry only: how often null was sent, and whether the model allows null (the developer's choice or the data). */
    nulls?: { observed: number; allowed: boolean; decided: boolean };
    /** Twin only: updates that removed the property (null in a twin update means "remove"). */
    removals?: number;
    /** False when Copilot gets this field without its sample values (Identity and Metadata fields). */
    samplesShared: boolean;
}
export interface SummaryViewShape {
    signature: string; label: string; defaultName: string; devices: number; untyped: number; fieldCount: number; existingTypes: string[];
    related: { label: string; overlapPct: number }[];
    /** Within a device type of several field layouts: fields only this layout sends, and fields the others send but it does not. */
    extra: string[]; missing: string[];
    /** Set when devices with the same fields were split by a type field value (for example assetType = pump). */
    split?: { path: string; value: string };
}
export interface SummaryViewDeviceType {
    name: string; decided: boolean; devices: number; fields: number; shapes: SummaryViewShape[]; components: string[];
    /** The developer's title, description and model ID for the main model (empty when the defaults are used). */
    title?: string; description?: string; id?: string;
    /** The model ID used when the developer gives none. */
    defaultId: string;
}
export interface SummaryViewRow { id: string; deviceType: string; component: string; label: string; devices: number; }
export interface ExampleNode { key: string; field?: string; value?: string; children?: ExampleNode[]; }
export interface SummaryViewMessage {
    id: number; eventKind: string; kind: string; component: string; discriminator?: string; messageType?: string;
    fields: string[]; messages: number; devices: number; example: ExampleNode[];
}
export interface SummaryViewCoverage {
    /** `observations` are the sampled ones; `total` is how many were read before sampling (sample imports only). */
    kinds: { kind: string; label: string; observations: number; total?: number; devices: number; status: "missing" | "low" | "ok" }[];
    origin: "samples" | "kusto" | "unknown"; files: number; truncated: boolean; canAddSamples: boolean; timeRange?: { start: string; end: string };
}
export interface SummaryView {
    totals: { devices: number; typed: number; untyped: number; observations: number; eventKinds: string[]; shapes: number; components: string[] };
    warnings: string[];
    existingTypes: { id: string; status: "confirmed" | "placeholder" | "unconfirmed"; devices: number }[];
    coverage: SummaryViewCoverage; deviceTypes: SummaryViewDeviceType[]; instructions: string; instructionsMaxLength: number;
    fields: SummaryViewField[]; rows: SummaryViewRow[]; messages: SummaryViewMessage[]; classes: FieldClass[];
    /** Device types that send mostly the same fields and may be the same device; `differentBy` names the type field that split them. */
    similar: { left: string; right: string; overlapPct: number; differentBy?: string }[];
    /** What the sample is missing, why it matters, and the fix. */
    checks: CoverageCheck[];
}
/** Device types sharing at least this share of their fields are suggested for merging. */
export const similarDeviceTypes = 0.8;

const sourceLabels: { [source: string]: string } = { measurement: "Telemetry", reported: "Twin", desired: "Twin" };
const kindLabels: { [kind: string]: string } = { measurement: "Telemetry", lifecycle: "Twin updates" };
/** Observations per data kind below which the sample is flagged as small (the meeting guidance is roughly 100 to 1,000 events). */
export const minimumObservations = 100;

function shapeKeys(shape: string): Set<string> {
    const keys = new Set<string>();
    for (const token of shapeTokens(shape)) {
        const first = token.indexOf(":"), last = token.lastIndexOf(":");
        if (first > 0 && last > first) { keys.add(JSON.stringify([token.slice(0, first), token.slice(first + 1, last)])); }
    }
    return keys;
}

function behavior(summary: DataSummary, source: string, path: string): string[] {
    const tags: string[] = [];
    const dynamics = summary.fieldDynamics?.find(row => row.Source === source && row.Path === path);
    const local = summary.local?.fields.find(row => row.Source === source && row.Path === path);
    if (dynamics) {
        if (dynamics.IncreasingPct !== null && dynamics.IncreasingPct >= 95 && (dynamics.Transitions || 0) > 0) { tags.push("always increasing"); }
        if (dynamics.ConstantEverywhere) { tags.push("same value everywhere"); }
        else if (dynamics.ConstantPerDevice) { tags.push("fixed per device"); }
        else if (dynamics.ChangeRatePct !== null) { tags.push(`changes in ${dynamics.ChangeRatePct}% of updates`); }
        if (dynamics.TrueRatioPct !== null) { tags.push(`true ${dynamics.TrueRatioPct}%`); }
        if (dynamics.MedianIntervalSec !== null) { tags.push(`every ~${dynamics.MedianIntervalSec}s`); }
    } else if (local) {
        if (local.counterCandidate) { tags.push("always increasing"); }
        if (local.constant) { tags.push("same value everywhere"); }
        if (local.trueRatio !== undefined) { tags.push(`true ${Math.round(local.trueRatio * 100)}%`); }
    }
    if (local?.enumCandidate) { tags.push("few distinct values"); }
    const total = local ? Object.values(local.types).reduce((sum, count) => sum + count, 0) : 0;
    if (source === "measurement" && local?.types.null) { tags.push(`null in ${Math.max(1, Math.round(100 * local.types.null / total))}% of messages`); }
    if (local?.removals) { tags.push(`removed ${local.removals} ${local.removals === 1 ? "time" : "times"} (set to null)`); }
    return tags;
}

function sampleText(field: SummaryViewField): string {
    if (!field.samples.length) { return field.type === "object" ? "{}" : "…"; }
    const sample = field.samples[0];
    return field.type === "string" || field.type === "datetime" ? JSON.stringify(sample) : sample;
}

/** A representative message assembled from sampled values (not a real message), with each leaf linked to its field. */
function exampleMessage(keys: string[], fields: SummaryViewField[], relative: (field: SummaryViewField) => string): ExampleNode[] {
    const roots: ExampleNode[] = keys.map(key => ({ key }));
    let leaves = 0;
    for (const field of fields) {
        const parts = relative(field).split("/");
        let siblings = roots;
        let node: ExampleNode | undefined;
        for (const [depth, part] of parts.entries()) {
            node = siblings.find(item => item.key === part);
            if (!node) {
                if (depth === 0) { break; }
                node = { key: part };
                siblings.push(node);
            }
            if (depth < parts.length - 1) { node.children = node.children || []; siblings = node.children; }
        }
        if (node && node.key === parts[parts.length - 1] && !node.children && leaves < 200) {
            node.field = field.key; node.value = sampleText(field); leaves++;
        }
    }
    return roots;
}

/** Everything the data summary editor shows, derived only from the summary file, confirmed types and the deterministic draft. */
export function buildSummaryView(summary: DataSummary, confirmedTypes: string[] = [], targets: FieldTarget[] = [], organization = "example"): SummaryView {
    const componentOf = (source: string, path: string): string => {
        const head = path.split("/")[0];
        return path.includes("/") && summary.components.some(row => row.Source === source && row.Component === head) ? head : "";
    };
    const shapeSets = summary.entityShapes.map(shape => shapeKeys(shape.Shape));
    const groups = deviceTypeGroups(summary);
    const defaultNames = new Map(deviceTypeGroups({ ...summary, decisions: undefined }).map(group => [group.shapes[0], group.name]));
    const single = groups.length === 1;
    const rows: SummaryViewRow[] = [];
    const deviceTypes: SummaryViewDeviceType[] = groups.map((group, position) => {
        const keys = new Set(group.shapes.reduce<string[]>((all, index) => all.concat([...shapeSets[index]]), []));
        const components = [...new Set([...keys].map(key => { const [source, path] = JSON.parse(key); return componentOf(source, path); }))]
            .sort((a, b) => a === "" ? -1 : b === "" ? 1 : a.localeCompare(b));
        const devices = group.shapes.reduce((sum, index) => sum + summary.entityShapes[index].EntityCount, 0);
        for (const component of components) {
            const part = component ? `${component} component` : "Main model";
            rows.push({ id: `${position}|${component}`, deviceType: group.name, component, devices, label: single ? part : `${group.name} · ${part}` });
        }
        const paths = (index: number): Set<string> => new Set([...shapeSets[index]].map(key => JSON.parse(key)[1] as string));
        return {
            name: group.name, decided: group.decided, devices, fields: keys.size, components: components.filter(Boolean),
            ...(group.title ? { title: group.title } : {}), ...(group.description ? { description: group.description } : {}), ...(group.id ? { id: group.id } : {}),
            defaultId: defaultModelId(organization, modelFileStem(group.name)),
            shapes: group.shapes.map(index => {
                const shape = summary.entityShapes[index];
                const own = paths(index);
                const others = group.shapes.filter(other => other !== index).map(paths);
                const extra = others.length ? [...own].filter(path => others.every(set => !set.has(path))).sort() : [];
                const missing = others.length ? [...new Set(others.reduce<string[]>((all, set) => all.concat([...set]), []))].filter(path => !own.has(path)).sort() : [];
                return {
                    extra, missing,
                    ...(shapeSplit(shape.Shape) ? { split: { path: shapeSplit(shape.Shape).path, value: shapeSplit(shape.Shape).value } } : {}),
                    signature: shape.Shape, label: `S${index + 1}`, defaultName: defaultNames.get(index), devices: shape.EntityCount, untyped: shape.UntypedEntityCount,
                    fieldCount: shape.FieldCount, existingTypes: shape.ExistingEntityTypeIds,
                    related: summary.entityShapes.map((_other, other) => ({ label: `S${other + 1}`, overlapPct: Math.round(jaccard(shapeSets[index], shapeSets[other]) * 100), other }))
                        .filter(item => item.other !== index && item.overlapPct > 0).sort((a, b) => b.overlapPct - a.overlapPct).slice(0, 5)
                        .map(({ label, overlapPct }) => ({ label, overlapPct })),
                };
            }),
        };
    });
    const localFields = new Map((summary.local?.fields || []).map(row => [JSON.stringify([row.Source, row.Path]), row]));
    const byType = (key: string): SummaryViewField["byType"] => {
        const perShape = localFields.get(key)?.byShape;
        if (!perShape) { return undefined; }
        const [source, path]: string[] = JSON.parse(key);
        const exactShapes = exactRange(summary, source, path)?.byShape || [];
        const types = groups.map(group => {
            const items = perShape.filter(item => group.shapes.includes(item.shape));
            if (!items.length) { return undefined; }
            const lows = items.map(item => item.min).filter((value): value is number => value !== null);
            const highs = items.map(item => item.max).filter((value): value is number => value !== null);
            const exact = exactShapes.filter(item => group.shapes.includes(item.shape));
            return { deviceType: group.name, min: lows.length ? Math.min(...lows) : null, max: highs.length ? Math.max(...highs) : null,
                samples: [...new Set(items.reduce<string[]>((all, item) => all.concat(item.samples), []))].slice(0, 5),
                ...(exact.length ? { exactMin: Math.min(...exact.map(item => item.min)), exactMax: Math.max(...exact.map(item => item.max)) } : {}) };
        }).filter((item): item is NonNullable<typeof item> => item !== undefined);
        return types.length > 1 ? types : undefined;
    };
    // A twin field the device reports and the cloud also sets is one affordance: shown once, writable.
    const desiredPaths = new Set(summary.fieldReport.filter(row => row.Source === "desired").map(row => row.Path));
    const reportedPaths = new Set(summary.fieldReport.filter(row => row.Source === "reported").map(row => row.Path));
    const fields = summary.fieldReport.filter(row => row.Source !== "desired" || !reportedPaths.has(row.Path)).map((row): SummaryViewField => {
        const key = JSON.stringify([row.Source, row.Path]);
        const merged = row.Source === "reported" && desiredPaths.has(row.Path);
        const keys = merged ? [key, JSON.stringify(["desired", row.Path])] : [key];
        const perType = byType(key);
        const exact = exactRange(summary, row.Source, row.Path);
        const component = componentOf(row.Source, row.Path);
        const rule = ruleClass(summary, row.Source, row.Path);
        const decided = developerClass(summary, row.Source, row.Path);
        const known = developerContext(summary, row.Source, row.Path) || (merged ? developerContext(summary, "desired", row.Path) : undefined);
        const telemetry = row.Source === "measurement";
        const local = localFields.get(key);
        const valueTypes = row.ObservedType.split(/\s*\|\s*/).filter(type => type && type !== "null");
        const inTypes = groups.filter(group => group.shapes.some(index => keys.some(item => shapeSets[index].has(item)))).map(group => group.name);
        const seen = new Set<string>();
        return {
            key, source: row.Source, sourceLabel: sourceLabels[row.Source] || row.Source, path: row.Path, component,
            name: (component ? row.Path.slice(component.length + 1) : row.Path).split("/").join(" › "),
            type: row.IntegerOnly ? "integer" : valueTypes.join(" | ") || "null",
            devices: row.EntityCount, deviceCoveragePct: row.EntityCoveragePct, observations: row.ObservationCount,
            messageCoveragePct: row.ObservationCoveragePct, distinct: row.DistinctValues, min: row.MinValue, max: row.MaxValue,
            samples: row.SampleValues.slice(0, 5), behavior: behavior(summary, row.Source, row.Path),
            ruleClass: rule, decidedClass: decided, class: decided || rule, included: (decided || rule) !== "message-metadata",
            ...(row.Source === "desired" || merged ? { writable: true } : {}),
            rows: groups.map((group, position) => group.shapes.some(index => keys.some(item => shapeSets[index].has(item))) ? `${position}|${component}` : "").filter(Boolean),
            ...(known?.unit ? { unit: known.unit } : {}), ...(known?.description ? { description: known.description } : {}),
            ...(perType ? { byType: perType } : {}),
            ...(exact ? { exact: { min: exact.Min, max: exact.Max, count: exact.Count } } : {}),
            deviceTypes: inTypes,
            kind: isEvent(summary, row.Source, row.Path) ? "event" : "property", canBeEvent: telemetry,
            ...(telemetry ? { nulls: { observed: local?.types.null || (observedNull(summary, row.Source, row.Path) ? 1 : 0),
                allowed: allowsNull(summary, row.Source, row.Path),
                decided: !!summary.decisions?.nullable?.some(item => item.source === row.Source && item.path === row.Path) } } : {}),
            ...(local?.removals ? { removals: local.removals } : {}),
            samplesShared: samplesShared(summary, row.Source, row.Path),
            previews: targets.filter(target => target.path === row.Path && (target.source === row.Source || merged && target.source === "desired"))
                .filter(target => {
                    const id = [target.deviceType, target.file, target.pointer, target.excluded].join("\u0000");
                    return !seen.has(id) && !!seen.add(id);
                }).map(target => ({
                    deviceType: target.deviceType, ...(isPlaced(target) ? { file: target.file, pointer: target.pointer, property: target.property } : { excluded: target.excluded }),
                })),
            messages: [],
        };
    });
    const messages = summary.messageShapes.map((row, id): SummaryViewMessage => {
        const telemetry = row.EventKind !== "lifecycle";
        const keys = row.MessageShape.split("|").filter(Boolean);
        // Labelled message types (for example messageType) list their own leaf fields, so only those belong to the message.
        const paths = row.Paths ? new Set(row.Paths.split("|").filter(Boolean)) : undefined;
        const relative = (field: SummaryViewField): string => telemetry && row.Component ? field.path.slice(row.Component.length + 1) : field.path;
        const candidates = fields.filter(field => (telemetry ? field.source === "measurement" && field.component === row.Component : field.source === "reported") &&
            (paths ? paths.has(relative(field)) : keys.includes(relative(field).split("/")[0])));
        candidates.forEach(field => field.messages.push(id));
        return { id, eventKind: kindLabels[row.EventKind] || row.EventKind, kind: row.EventKind, component: row.Component,
            ...(row.MessageType ? { discriminator: row.Discriminator, messageType: row.MessageType } : {}),
            fields: paths ? [...paths] : keys, messages: row.Messages, devices: row.Entities, example: exampleMessage(keys, candidates, relative) };
    });
    const observed = summary.local?.origin === "samples" ? summary.local.entities : undefined;
    const devices = observed ? observed.length : summary.entityShapes.reduce((sum, row) => sum + row.EntityCount, 0);
    const untyped = observed ? observed.filter(entity => !entity.typeIds.length).length :
        summary.entityShapes.reduce((sum, row) => sum + row.UntypedEntityCount, 0);
    const existing = new Map<string, number>();
    for (const shape of summary.entityShapes) {
        for (const id of shape.ExistingEntityTypeIds) { existing.set(id, (existing.get(id) || 0) + shape.EntityCount - shape.UntypedEntityCount); }
    }
    const existingTypes = [...existing].map(([id, count]) => ({ id, devices: count,
        status: /^urn:example:/i.test(id) ? "placeholder" as const : confirmedTypes.includes(id) ? "confirmed" as const : "unconfirmed" as const }));
    const warnings = [...(summary.local?.warnings || [])];
    for (const type of existingTypes.filter(item => item.status !== "confirmed")) {
        warnings.push(`${type.id} is ${type.status === "placeholder" ? "a placeholder" : "not confirmed as a usable model"}: a new model is recommended for its devices.`);
    }
    const coverage: SummaryViewCoverage = {
        kinds: ["measurement", "lifecycle"].map(kind => {
            const row = summary.overview.find(item => item.EventKind === kind);
            const observations = row?.Observations || 0;
            const total = summary.local?.kindTotals?.[kind];
            return { kind, label: kindLabels[kind], observations, ...(total !== undefined ? { total } : {}), devices: row?.Entities || 0,
                status: !row ? "missing" as const : observations < minimumObservations ? "low" as const : "ok" as const };
        }),
        origin: summary.local?.origin || "unknown", files: summary.local?.files.length || 0,
        truncated: (summary.local?.files || []).some(file => file.truncated),
        canAddSamples: summary.local?.origin === "samples" && !!summary.local.sources?.length,
        ...(summary.local?.timeRange ? { timeRange: summary.local.timeRange } : {}),
    };
    return {
        totals: { devices, typed: devices - untyped, untyped, observations: summary.overview.reduce((sum, row) => sum + row.Observations, 0),
            eventKinds: summary.overview.map(row => kindLabels[row.EventKind] || row.EventKind), shapes: summary.entityShapes.length,
            components: [...new Set(summary.components.map(row => row.Component))].sort() },
        warnings, existingTypes, coverage, deviceTypes, fields, rows, messages, classes: fieldClasses, instructions: summary.decisions?.instructions || "", instructionsMaxLength,
        similar: similarPairs(deviceTypes, groups.map(group => new Set(group.shapes.reduce<string[]>((all, index) => all.concat([...shapeSets[index]]), [])))),
        checks: coverageChecks(summary),
    };
}

function similarPairs(types: SummaryViewDeviceType[], fieldSets: Set<string>[]): SummaryView["similar"] {
    const pairs: SummaryView["similar"] = [];
    // Both device types were split from the same fields by one type field: say so instead of only "share 100%".
    const splitBy = (type: SummaryViewDeviceType): string | undefined =>
        type.shapes.every(shape => shape.split) && new Set(type.shapes.map(shape => shape.split.path)).size === 1 ? type.shapes[0].split.path : undefined;
    for (let left = 0; left < types.length; left++) {
        for (let right = left + 1; right < types.length; right++) {
            const overlap = jaccard(fieldSets[left], fieldSets[right]);
            const by = splitBy(types[left]);
            if (overlap >= similarDeviceTypes) {
                pairs.push({ left: types[left].name, right: types[right].name, overlapPct: Math.round(overlap * 100),
                    ...(by && by === splitBy(types[right]) ? { differentBy: by } : {}) });
            }
        }
    }
    return pairs.sort((a, b) => b.overlapPct - a.overlapPct);
}

// Changing the developer's decisions lives in summary/decisions; re-exported for existing callers.
export { carryDecisions, withAffordance, withClassification, withDeviceTypes, withFieldContext, withIncluded, withInstructions, withNullable } from "./decisions";

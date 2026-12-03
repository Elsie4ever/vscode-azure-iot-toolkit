// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Copilot's part of generation: short per-field descriptions, asked for in parts so every answer stays small.
// The extension builds and validates the Thing Models itself, so Copilot never writes model JSON.

import { isObject, JsonObject } from "../detect";
import { DataSummary, FieldClass, fieldClasses } from "../summary/model";
import type { Confidence } from "./doGeneration";

/** A summary field as Copilot sees it: a short id (F1, F2, …) for one Source and Path. */
export interface PromptField { id: string; source: string; path: string; numeric: boolean; text: boolean; }
export interface FieldEnrichment {
    title?: string; description?: string; unit?: string; format?: string; class?: FieldClass;
    confidence: Confidence; evidence: string; alternatives: unknown[];
}
export interface TextEnrichment { title?: string; description?: string; confidence: Confidence; evidence: string; }
export interface SuggestionEnrichment { kind: SuggestionKind; proposedValue: unknown; confidence: Confidence; rationale: string; }
export interface AdditionEnrichment {
    deviceType: string; component: string; name: string; type: "number" | "integer" | "boolean" | "string"; writable: boolean;
    title: string; description: string; unit?: string; rationale: string;
}
export interface Enrichment {
    /** Keyed by fieldKey(source, path). */
    fields: Map<string, FieldEnrichment>;
    suggestions: Map<string, SuggestionEnrichment[]>;
    deviceTypes: Map<string, TextEnrichment>;
    components: Map<string, TextEnrichment>;
    questions: string[];
    additions: AdditionEnrichment[];
}
export type SuggestionKind = "range" | "enum" | "event" | "rename" | "exclude" | "include" | "duplicate" | "other";
/** What a part may describe: its fields, and in part 1 the device types, components and requested additions. */
export interface PartScope {
    fields: PromptField[];
    first: boolean;
    deviceTypes: { name: string; components: string[] }[];
    fixedClasses: Set<string>;
    instructed: boolean;
}

/** Fields per part. About 80 short entries keep an answer near 5,000 tokens, well inside every Copilot model's output limit. */
export const fieldsPerPart = 80;
export const formats = ["date-time", "date", "time", "duration", "uri", "email", "uuid", "ipv4", "ipv6", "hostname"];
const kinds: SuggestionKind[] = ["range", "enum", "event", "rename", "exclude", "include", "duplicate", "other"];
const confidences: Confidence[] = ["high", "medium", "low"];
const fullEntityId = /urn:azureiot:adr:/i;
const propertyName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export const fieldKey = (source: string, path: string): string => JSON.stringify([source, path]);
export function emptyEnrichment(): Enrichment {
    return { fields: new Map(), suggestions: new Map(), deviceTypes: new Map(), components: new Map(), questions: [], additions: [] };
}

/** Every distinct summary field with a stable id, in field report order. */
export function promptFields(summary: DataSummary): PromptField[] {
    const fields = new Map<string, PromptField & { types: Set<string> }>();
    for (const row of summary.fieldReport) {
        const key = fieldKey(row.Source, row.Path);
        const field = fields.get(key) || { id: `F${fields.size + 1}`, source: row.Source, path: row.Path, numeric: false, text: false, types: new Set<string>() };
        row.ObservedType.split(/\s*\|\s*/).filter((type) => type && type !== "null").forEach((type) => field.types.add(type));
        fields.set(key, field);
    }
    return [...fields.values()].map(({ types, ...field }) => ({
        ...field, numeric: types.size > 0 && [...types].every((type) => type === "number"), text: types.size > 0 && [...types].every((type) => type === "string"),
    }));
}

/** Splits fields into balanced parts of at most fieldsPerPart; a summary without fields still has one part. */
export function promptParts(fields: PromptField[], size = fieldsPerPart): PromptField[][] {
    const count = Math.max(1, Math.ceil(fields.length / size));
    const each = Math.ceil(fields.length / count);
    return Array.from({ length: count }, (_value, index) => fields.slice(index * each, (index + 1) * each));
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const obj = (value: unknown): JsonObject => isObject(value) ? value : {};
function short(value: unknown, limit: number): string | undefined {
    if (typeof value !== "string") { return undefined; }
    const trimmed = value.trim().replace(/\s+/g, " ");
    return trimmed && trimmed.length <= limit ? trimmed : undefined;
}
const confidence = (value: unknown): Confidence | undefined => confidences.includes(value as Confidence) ? value as Confidence : undefined;

// Uncertainty is carried by confidence, evidence and alternatives, so titles and descriptions read as plain statements.
const hedgeWords = "most likely|more likely|likely|probably|possibly|presumably|perhaps|maybe|apparently|approximately|roughly|seemingly|potentially";
const hedges = new RegExp(`\\b(?:${hedgeWords})\\b,?\\s*`, "gi");
const leadingHedge = new RegExp(`^\\s*(?:${hedgeWords})\\b`, "i");
/** Removes uncertainty wording ("likely", "approximately", "appears to be", …) from a title or description. */
export function plainStatement(text: string | undefined): string | undefined {
    if (!text) { return text; }
    const leading = leadingHedge.test(text);
    const plain = text.replace(/\b(?:appears|seems) to be\b/gi, "is").replace(/\b(?:appear|seem) to be\b/gi, "are")
        .replace(hedges, "").replace(/\(\s*\)/g, "").replace(/\(\s+/g, "(").replace(/\s+([,.;:)])/g, "$1")
        .replace(/^[\s,;:]+/, "").replace(/\s{2,}/g, " ").trim();
    if (!plain) { return undefined; }
    return leading ? plain.charAt(0).toUpperCase() + plain.slice(1) : plain;
}

/**
 * Checks one part's answer. Contract errors (stable codes, never reply content) ask for a repair; single unusable entries
 * are dropped and counted, so one odd entry never discards a whole answer.
 */
export function checkEnrichment(value: unknown, scope: PartScope): { errors: string[]; enrichment?: Enrichment; dropped: number } {
    try {
        if (typeof value === "string") {
            const trimmed = value.trim();
            const fence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed);
            value = JSON.parse(fence ? fence[1] : trimmed);
        }
    } catch { return { errors: ["reply.json.invalid"], dropped: 0 }; }
    if (!isObject(value)) { return { errors: ["reply.object.required"], dropped: 0 }; }
    if (fullEntityId.test(JSON.stringify(value))) { return { errors: ["reply.device-identifiers.forbidden"], dropped: 0 }; }
    if (!Array.isArray(value.fields)) { return { errors: ["reply.fields.required"], dropped: 0 }; }
    const result = emptyEnrichment();
    let dropped = 0;
    const byId = new Map(scope.fields.map((field) => [field.id, field]));
    for (const item of list(value.fields).map(obj)) {
        const field = byId.get(String(item.id));
        const sure = confidence(item.confidence), evidence = short(item.evidence, 300);
        if (!field || !sure || !evidence || result.fields.has(fieldKey(field.source, field.path))) { dropped++; continue; }
        const entry: FieldEnrichment = { confidence: sure, evidence, alternatives: list(item.alternatives).slice(0, 5).filter((alternative) =>
            ["string", "number", "boolean"].includes(typeof alternative)) };
        const title = plainStatement(short(item.title, 80)), description = plainStatement(short(item.description, 500)), unit = short(item.unit, 60);
        if (title) { entry.title = title; }
        if (description) { entry.description = description; }
        if (unit && field.numeric) { entry.unit = unit; }
        if (field.text && formats.includes(item.format as string)) { entry.format = item.format as string; }
        if (fieldClasses.includes(item.class as FieldClass) && !scope.fixedClasses.has(fieldKey(field.source, field.path))) { entry.class = item.class as FieldClass; }
        if (!entry.title && !entry.description && !entry.unit && !entry.format && !entry.class) { dropped++; continue; }
        result.fields.set(fieldKey(field.source, field.path), entry);
    }
    if (scope.fields.length && !result.fields.size) { return { errors: ["reply.fields.unusable"], dropped }; }
    for (const item of list(value.suggestions).map(obj)) {
        const field = byId.get(String(item.id));
        const sure = confidence(item.confidence), rationale = short(item.rationale, 300);
        let size = Infinity;
        try { size = JSON.stringify(item.proposedValue ?? null).length; } catch { /* counted as unusable */ }
        if (!field || !sure || !rationale || !kinds.includes(item.kind as SuggestionKind) || size > 2000) { dropped++; continue; }
        const key = fieldKey(field.source, field.path);
        const entries = result.suggestions.get(key) || [];
        if (entries.length < 3) { entries.push({ kind: item.kind as SuggestionKind, proposedValue: item.proposedValue ?? null, confidence: sure, rationale }); }
        result.suggestions.set(key, entries);
    }
    if (!scope.first) { return { errors: [], enrichment: result, dropped }; }
    const names = new Map(scope.deviceTypes.map((type) => [type.name, type]));
    const components = new Set(scope.deviceTypes.reduce<string[]>((all, type) => all.concat(type.components), []));
    const describe = (item: JsonObject): TextEnrichment | undefined => {
        const sure = confidence(item.confidence), evidence = short(item.evidence, 300) || "Interpreted from the summary.";
        const title = plainStatement(short(item.title, 80)), description = plainStatement(short(item.description, 500));
        return sure && (title || description) ? { confidence: sure, evidence, ...(title ? { title } : {}), ...(description ? { description } : {}) } : undefined;
    };
    for (const item of list(value.deviceTypes).map(obj)) {
        const text = describe(item);
        if (!text || !names.has(String(item.name)) || result.deviceTypes.has(String(item.name))) { dropped++; continue; }
        result.deviceTypes.set(String(item.name), text);
    }
    for (const item of list(value.components).map(obj)) {
        const text = describe(item);
        if (!text || !components.has(String(item.name)) || result.components.has(String(item.name))) { dropped++; continue; }
        result.components.set(String(item.name), text);
    }
    result.questions = list(value.questions).map((question) => short(question, 300)).filter((question): question is string => !!question).slice(0, 5);
    for (const item of list(value.additions).map(obj)) {
        const type = names.get(String(item.deviceType));
        const component = typeof item.component === "string" ? item.component.trim() : "";
        const title = plainStatement(short(item.title, 80)), description = plainStatement(short(item.description, 500)), rationale = short(item.rationale, 300);
        const name = String(item.name);
        if (!scope.instructed || !type || (component && !type.components.includes(component)) || !propertyName.test(name) || name in Object.prototype ||
            !["number", "integer", "boolean", "string"].includes(item.type as string) || !title || !description || !rationale ||
            result.additions.length >= 20) { dropped++; continue; }
        const unit = short(item.unit, 60);
        result.additions.push({ deviceType: type.name, component, name, type: item.type as AdditionEnrichment["type"], writable: item.writable === true,
            title, description, rationale, ...(unit && (item.type === "number" || item.type === "integer") ? { unit } : {}) });
    }
    return { errors: [], enrichment: result, dropped };
}

/** Adds one part's answer to the answers so far (later parts never overwrite earlier entries). */
export function mergeEnrichment(target: Enrichment, part: Enrichment): void {
    for (const [key, value] of part.fields) { if (!target.fields.has(key)) { target.fields.set(key, value); } }
    for (const [key, value] of part.suggestions) { if (!target.suggestions.has(key)) { target.suggestions.set(key, value); } }
    for (const [key, value] of part.deviceTypes) { if (!target.deviceTypes.has(key)) { target.deviceTypes.set(key, value); } }
    for (const [key, value] of part.components) { if (!target.components.has(key)) { target.components.set(key, value); } }
    target.questions.push(...part.questions.filter((question) => !target.questions.includes(question)));
    target.additions.push(...part.additions);
}

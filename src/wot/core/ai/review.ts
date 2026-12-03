// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject, JsonObject } from "../detect";
import { Confidence, DeviceTypeDraft, DoReply, Interpretation, Suggestion } from "./doGeneration";

/**
 * Notes kept beside a generated device type (in the workspace's hidden .wot/review folder). The model editor shows
 * Copilot's uncertain guesses and its suggestions from them as information hints with quick fixes.
 */
export interface ReviewNotes {
    version: 1;
    source: "copilot" | "deterministic";
    generatedAt: string;
    modelsFolder: string;
    deviceType: DeviceTypeDraft;
    assignmentScope: "all-shape-devices" | "untyped-or-unconfirmed-shape-devices";
    models: string[];
    interpretations: Interpretation[];
    suggestions: Suggestion[];
    /** Per property: where it came from in the data and who described it, for the model preview. */
    properties?: PropertyNote[];
}
export interface PropertyNote {
    file: string; pointer: string; source: string;
    /** Copilot described it (with its confidence), the developer gave its unit or meaning, or only rules were used. */
    origin: "copilot" | "developer" | "rules"; confidence?: Confidence; developer?: boolean;
}

function propertyNotes(reply: DoReply, files: Set<string>): PropertyNote[] {
    return (reply.fieldSources || []).filter((item) => files.has(item.file)).map((item) => {
        const described = reply.interpretations.filter((entry) => entry.file === item.file && entry.pointer === item.pointer &&
            ["title", "description", "unit", "format"].includes(entry.aspect));
        const copilot = described.find((entry) => entry.origin === "copilot");
        const developer = described.some((entry) => entry.origin === "developer");
        return { file: item.file, pointer: item.pointer, source: item.source, origin: copilot ? "copilot" : developer ? "developer" : "rules",
            ...(copilot ? { confidence: copilot.confidence } : {}), ...(copilot && developer ? { developer: true } : {}) };
    });
}

export function createReviewNotes(reply: DoReply, source: ReviewNotes["source"], modelsFolder: string,
    generatedAt = new Date().toISOString()): { file: string; notes: ReviewNotes }[] {
    return reply.deviceTypes.map((deviceType) => {
        const models = reply.models.filter((model) => model.deviceType === deviceType.name);
        const main = models.find((model) => model.role === "main");
        if (!main) { throw new Error("Each device type needs a main model before its review notes are created."); }
        const files = new Set(models.map((model) => model.file));
        return {
            file: main.file.replace(/\.tm\.json$/i, ".json"),
            notes: {
                version: 1, source, generatedAt, modelsFolder, deviceType,
                assignmentScope: deviceType.recommendation.action === "create-new-model" ? "all-shape-devices" : "untyped-or-unconfirmed-shape-devices",
                models: [...files],
                // Only Copilot's own guesses worth checking become hints; rule-based text and developer facts are not guesses.
                interpretations: source === "copilot" ? reply.interpretations.filter((item) => files.has(item.file) && item.origin === "copilot" && worthChecking(item)) : [],
                suggestions: reply.suggestions.filter((item) => files.has(item.file)),
                properties: propertyNotes(reply, files),
            },
        };
    });
}

export function isReviewNotes(value: unknown): value is ReviewNotes {
    return isObject(value) && value.version === 1 && Array.isArray(value.models) && value.models.every((file) => typeof file === "string") &&
        Array.isArray(value.interpretations) && Array.isArray(value.suggestions) && typeof value.modelsFolder === "string";
}

/** "/properties/a/properties/b" → ["properties", "a", "properties", "b"] (a JSON path for editing). */
export function jsonPath(pointer: string): string[] {
    return pointer ? pointer.split("/").slice(1).map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~")) : [];
}
function at(model: JsonObject, path: string[]): unknown {
    let current: unknown = model;
    for (const key of path) {
        if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, key)) { return undefined; }
        current = current[key];
    }
    return current;
}

/** Guesses worth a closer look: only what Copilot itself was unsure about (low confidence). */
export function worthChecking(item: Pick<Interpretation, "aspect" | "confidence">): boolean {
    return item.confidence === "low" && ["unit", "title", "description", "format"].includes(item.aspect);
}

function rangeOf(value: unknown): { minimum: number; maximum: number } | undefined {
    if (Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === "number")) { return { minimum: value[0] as number, maximum: value[1] as number }; }
    if (isObject(value)) {
        const minimum = typeof value.minimum === "number" ? value.minimum : value.min;
        const maximum = typeof value.maximum === "number" ? value.maximum : value.max;
        if (typeof minimum === "number" && typeof maximum === "number") { return { minimum, maximum }; }
    }
    return undefined;
}
function display(value: unknown): string {
    const range = rangeOf(value);
    if (range) { return `${range.minimum} to ${range.maximum}`; }
    if (Array.isArray(value)) { return value.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join(", "); }
    return typeof value === "string" ? value : JSON.stringify(value);
}

/** The edits a suggestion makes when applied, as JSON paths and values (undefined removes). */
export function suggestionEdits(suggestion: Suggestion): { path: string[]; value: unknown }[] | undefined {
    const path = jsonPath(suggestion.pointer);
    const range = suggestion.kind === "range" ? rangeOf(suggestion.proposedValue) : undefined;
    if (range) { return [{ path: [...path, "minimum"], value: range.minimum }, { path: [...path, "maximum"], value: range.maximum }]; }
    if (suggestion.kind === "enum" && Array.isArray(suggestion.proposedValue) && suggestion.proposedValue.length) { return [{ path: [...path, "enum"], value: suggestion.proposedValue }]; }
    if (suggestion.kind === "exclude") { return [{ path, value: undefined }]; }
    return undefined;
}

export interface ReviewHint {
    kind: "guess" | "suggestion"; index: number; pointer: string; message: string; confidence: Confidence; applyLabel?: string;
}

/** Hints for one model file: Copilot guesses still in the model that are worth checking, and open suggestions. */
export function hintsFor(model: JsonObject, file: string, notes: ReviewNotes): ReviewHint[] {
    const hints: ReviewHint[] = [];
    notes.interpretations.forEach((item, index) => {
        if (item.file !== file || !worthChecking(item)) { return; }
        const path = [...jsonPath(item.pointer), item.aspect];
        // A value the developer already changed is theirs, not a guess.
        if (JSON.stringify(at(model, path)) !== JSON.stringify(item.value)) { return; }
        const alternatives = item.alternatives.length ? ` Alternatives: ${item.alternatives.map(display).join(", ")}.` : "";
        hints.push({ kind: "guess", index, pointer: item.pointer + "/" + item.aspect, confidence: item.confidence,
            message: `Copilot guessed this ${item.aspect} (${item.confidence} confidence): ${item.evidence}${alternatives}` });
    });
    notes.suggestions.forEach((item, index) => {
        if (item.file !== file || at(model, jsonPath(item.pointer)) === undefined) { return; }
        // Notes written before standard semantic terms were removed may still hold them; they are no longer offered.
        if ((item.kind as string) === "semantic") { return; }
        const edits = suggestionEdits(item);
        const what = item.kind === "exclude" ? "removing this property" : item.kind === "range" ? `the range ${display(item.proposedValue)}` :
            item.kind === "enum" ? `the allowed values ${display(item.proposedValue)}` : `${item.kind}: ${display(item.proposedValue)}`;
        hints.push({ kind: "suggestion", index, pointer: item.pointer, confidence: item.confidence,
            message: `${notes.source === "copilot" ? "Copilot suggests" : "Suggestion:"} ${what} (${item.confidence} confidence). ${item.rationale}`,
            ...(edits ? { applyLabel: item.kind === "exclude" ? "Remove this property" : item.kind === "range" ? `Add range ${display(item.proposedValue)}` :
                `Add allowed values ${display(item.proposedValue)}` } : {}) });
    });
    return hints;
}

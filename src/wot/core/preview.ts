// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// The model preview's view model: a device type's main model and linked components as property cards, with the data
// source, who described each property (Copilot with its confidence, the developer, or rules), open hints and problems.

import { Confidence } from "./ai/doGeneration";
import { hintsFor, ReviewNotes } from "./ai/review";
import { isObject, JsonObject } from "./detect";
import { isAbsoluteModelId, ModelValidator } from "./validate";

export interface PreviewInput { file: string; text?: string; }
export type PreviewSource = "measurement" | "reported" | "desired" | "added" | "unknown";
export interface PreviewCard {
    /** The property name, and the names of the objects it is nested in (empty at the top level). */
    key: string; parents: string[]; pointer: string; title: string; description: string; type: string; format?: string; unit?: string;
    writable: boolean; range?: [number, number]; values?: string[];
    source: PreviewSource; origin: "copilot" | "developer" | "rules" | "unknown"; confidence?: Confidence; developer?: boolean; hints: string[];
    /** True for an event (a telemetry field the developer chose to model as an event). */
    event?: boolean;
}
export interface PreviewModel {
    file: string; role: "main" | "component"; instanceName?: string; title: string; id?: string; version?: string; description?: string;
    /** Set when the file is missing or is not valid JSON; the model then has no cards. */
    error?: string; problems: string[]; cards: PreviewCard[]; hints: number;
}
export interface ModelPreview {
    models: PreviewModel[]; notes: boolean;
    totals: { properties: number; components: number; hints: number; problems: number };
}

const sources: PreviewSource[] = ["measurement", "reported", "desired", "added"];

function typeName(schema: JsonObject): string {
    if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
        return [...new Set(((schema.oneOf || schema.anyOf) as unknown[]).filter(isObject).map(typeName))].join(" | ");
    }
    if (Array.isArray(schema.type)) { return schema.type.join(" | "); }
    if (schema.type === "array" && isObject(schema.items) && typeof schema.items.type === "string") { return `array of ${schema.items.type}`; }
    return typeof schema.type === "string" ? schema.type : "any";
}

function parse(input: PreviewInput): { model?: JsonObject; error?: string } {
    if (input.text === undefined) { return { error: "The model file was not found." }; }
    try {
        const value: unknown = JSON.parse(input.text);
        return isObject(value) ? { model: value } : { error: "The model is not a JSON object." };
    } catch { return { error: "The JSON cannot be read right now; fix the syntax to update the preview." }; }
}

function previewModel(input: PreviewInput, role: PreviewModel["role"], instanceName: string | undefined, notes: ReviewNotes | undefined,
    validate: ModelValidator): PreviewModel {
    const parsed = parse(input);
    const base = { file: input.file, role, ...(instanceName ? { instanceName } : {}) };
    if (!parsed.model) { return { ...base, title: instanceName || input.file, error: parsed.error, problems: [], cards: [], hints: 0 }; }
    const model = parsed.model;
    let issues: string[];
    try { issues = validate(model).map((issue) => `${issue.pointer || "/"}: ${issue.message}`); } catch { issues = ["The model could not be validated."]; }
    if (!isAbsoluteModelId(model.id)) { issues.unshift("The model needs an absolute id, for example urn:example:model:thermostat:1."); }
    const hints = notes ? hintsFor(model, input.file, notes) : [];
    const notesHere = (notes?.properties || []).filter((item) => item.file === input.file);
    const cards: PreviewCard[] = [];
    // Every data field is a card, however deeply nested; objects that only group fields are not.
    const visit = (properties: unknown, parents: string[], prefix: string): void => {
        for (const [key, value] of Object.entries(isObject(properties) ? properties : {})) {
            if (!isObject(value)) { continue; }
            const pointer = `${prefix}/properties/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
            const note = notesHere.find((item) => item.pointer === pointer);
            const nested = isObject(value.properties) && Object.keys(value.properties).length > 0;
            if (note || !nested) { cards.push(card(key, parents, pointer, value, note)); }
            if (nested) { visit(value.properties, [...parents, key], pointer); }
        }
    };
    const card = (key: string, parents: string[], pointer: string, schema: JsonObject, note: (typeof notesHere)[number] | undefined): PreviewCard => {
        const writable = schema.readOnly === false;
        const source: PreviewSource = sources.includes(note?.source as PreviewSource) ? note.source as PreviewSource : writable ? "desired" : "unknown";
        const result: PreviewCard = {
            key, parents, pointer, title: typeof schema.title === "string" && schema.title.trim() ? schema.title : key,
            description: typeof schema.description === "string" ? schema.description : "", type: typeName(schema), writable, source,
            origin: note ? note.origin : "unknown", hints: [],
        };
        if (typeof schema.format === "string") { result.format = schema.format; }
        if (typeof schema.unit === "string") { result.unit = schema.unit; }
        if (typeof schema.minimum === "number" && typeof schema.maximum === "number") { result.range = [schema.minimum, schema.maximum]; }
        if (Array.isArray(schema.enum)) { result.values = schema.enum.map((item) => typeof item === "string" ? item : JSON.stringify(item)); }
        if (note?.confidence) { result.confidence = note.confidence; }
        if (note?.developer) { result.developer = true; }
        return result;
    };
    visit(model.properties, [], "");
    // Events (telemetry the developer chose to model as events) are cards too; their data schema holds type, unit and range.
    for (const [key, value] of Object.entries(isObject(model.events) ? model.events : {})) {
        if (!isObject(value)) { continue; }
        const pointer = `/events/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
        const data = isObject(value.data) ? value.data : {};
        cards.push({ ...card(key, [], pointer, { ...data, title: value.title, description: value.description },
            notesHere.find((item) => item.pointer === pointer)), event: true });
    }
    // A hint belongs to the card whose pointer is the longest prefix of the hint's pointer.
    for (const hint of hints) {
        const owner = cards.filter((item) => hint.pointer === item.pointer || hint.pointer.startsWith(item.pointer + "/"))
            .sort((left, right) => right.pointer.length - left.pointer.length)[0];
        owner?.hints.push(hint.message);
    }
    return { ...base, title: typeof model.title === "string" && model.title.trim() ? model.title : input.file,
        ...(typeof model.id === "string" ? { id: model.id } : {}),
        ...(isObject(model.version) && typeof model.version.model === "string" ? { version: model.version.model } : {}),
        ...(typeof model.description === "string" ? { description: model.description } : {}),
        problems: issues.slice(0, 20), cards, hints: hints.length };
}

/** Component links of a main model: local tm:submodel hrefs with their instance names. */
export function componentLinks(text: string | undefined): { file: string; instanceName: string }[] {
    const parsed = parse({ file: "", text });
    const links = parsed.model && Array.isArray(parsed.model.links) ? parsed.model.links : [];
    return links.filter(isObject).filter((link) => link.rel === "tm:submodel" && typeof link.href === "string" && link.href.startsWith("./"))
        .map((link) => ({ file: String(link.href).slice(2), instanceName: typeof link.instanceName === "string" ? link.instanceName : String(link.href).slice(2) }));
}

/** Builds the preview of a main model and the components it links (components missing from `components` show as not found). */
export function buildModelPreview(main: PreviewInput, components: PreviewInput[], notes: ReviewNotes | undefined, validate: ModelValidator): ModelPreview {
    const models = [previewModel(main, "main", undefined, notes, validate),
        ...componentLinks(main.text).map((link) => previewModel(components.find((item) => item.file === link.file) || { file: link.file },
            "component", link.instanceName, notes, validate))];
    return { models, notes: !!notes, totals: {
        properties: models.reduce((sum, model) => sum + model.cards.length, 0), components: models.length - 1,
        hints: models.reduce((sum, model) => sum + model.hints, 0),
        problems: models.reduce((sum, model) => sum + model.problems.length + (model.error ? 1 : 0), 0),
    } };
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Changes to the developer's decisions in a data summary (categories, inclusion, null, events, field facts, device types,
// instructions) and carrying them over to a newly imported summary. Each change returns a new summary.

import { isAbsoluteModelId } from "../validate";
import { DataSummary, DeviceTypeDecision, FieldClass, fieldClasses, SummaryDecisions } from "./model";
import { deviceTypeGroups, observedNull, ruleClass } from "./rules";

/** Longest free-text instructions for Copilot, in characters (also the editor's and the webview's limit). */
export const instructionsMaxLength = 2000;

type DecisionLists = Required<Omit<SummaryDecisions, "version">>;
/** Applies a change to the developer decisions and drops empty lists and text (or the whole section). */
function updateDecisions(summary: DataSummary, change: (lists: DecisionLists) => void): DataSummary {
    const lists: DecisionLists = {
        classifications: [...(summary.decisions?.classifications || [])],
        deviceTypes: [...(summary.decisions?.deviceTypes || [])],
        fieldContext: [...(summary.decisions?.fieldContext || [])],
        instructions: summary.decisions?.instructions || "",
        nullable: [...(summary.decisions?.nullable || [])],
        events: [...(summary.decisions?.events || [])],
    };
    change(lists);
    const decisions: SummaryDecisions = { version: 1 };
    if (lists.classifications.length) { decisions.classifications = lists.classifications; }
    if (lists.deviceTypes.length) { decisions.deviceTypes = lists.deviceTypes; }
    if (lists.fieldContext.length) { decisions.fieldContext = lists.fieldContext; }
    if (lists.instructions.trim()) { decisions.instructions = lists.instructions.trim(); }
    if (lists.nullable.length) { decisions.nullable = lists.nullable; }
    if (lists.events.length) { decisions.events = lists.events; }
    const next: DataSummary = { ...summary };
    if (Object.keys(decisions).length > 1) { next.decisions = decisions; } else { delete next.decisions; }
    return next;
}

/** Sets the free-text instructions for Copilot; empty text removes them. */
export function withInstructions(summary: DataSummary, text: string): DataSummary {
    if (text.trim().length > instructionsMaxLength) { throw new Error("Keep instructions under 2,000 characters."); }
    if (/urn:azureiot:adr:/i.test(text)) { throw new Error("Remove full device IDs (urn:azureiot:adr:...) from the instructions."); }
    return updateDecisions(summary, lists => { lists.instructions = text; });
}

function requireField(summary: DataSummary, source: string, path: string): void {
    if (!summary.fieldReport.some(row => row.Source === source && row.Path === path)) { throw new Error("The field is not in this data summary."); }
}

/** Sets one developer category, or clears it when `value` is undefined or the rule's own class. */
export function withClassification(summary: DataSummary, source: string, path: string, value: FieldClass | undefined): DataSummary {
    requireField(summary, source, path);
    if (value !== undefined && !fieldClasses.includes(value)) { throw new Error("Unknown field category."); }
    return updateDecisions(summary, lists => {
        lists.classifications = lists.classifications.filter(item => item.source !== source || item.path !== path);
        if (value !== undefined && value !== ruleClass(summary, source, path)) { lists.classifications.push({ source, path, class: value }); }
    });
}

/**
 * Puts a field in the Thing Model or leaves it out. A twin field is one property whether the device reports it or the cloud
 * sets it, so both sources change together. Including restores the field's own category.
 */
export function withIncluded(summary: DataSummary, source: string, path: string, include: boolean): DataSummary {
    requireField(summary, source, path);
    const twin = source === "reported" || source === "desired";
    const sources = twin ? ["reported", "desired"].filter(item => summary.fieldReport.some(row => row.Source === item && row.Path === path)) : [source];
    return sources.reduce((next, item) => {
        const rule = ruleClass(next, item, path);
        const included = item === "desired" ? "setting" : item === "reported" ? "state" : "measurement";
        return withClassification(next, item, path, include ? rule === "message-metadata" ? included : undefined : "message-metadata");
    }, summary);
}

/** Allows or rules out null for a telemetry field; the choice matching what the data showed is not stored. */
export function withNullable(summary: DataSummary, source: string, path: string, allowed: boolean): DataSummary {
    requireField(summary, source, path);
    if (source !== "measurement") { throw new Error("Only telemetry fields can be null. In a twin update, null removes the property."); }
    return updateDecisions(summary, lists => {
        lists.nullable = lists.nullable.filter(item => item.source !== source || item.path !== path);
        if (allowed !== observedNull(summary, source, path)) { lists.nullable.push({ source, path, allowed }); }
    });
}

/** Models a telemetry field as an event, or back as a property. */
export function withAffordance(summary: DataSummary, source: string, path: string, kind: "property" | "event"): DataSummary {
    requireField(summary, source, path);
    if (kind === "event" && source !== "measurement") { throw new Error("Only telemetry fields can be events. Twin properties stay properties."); }
    return updateDecisions(summary, lists => {
        lists.events = lists.events.filter(item => item.source !== source || item.path !== path);
        if (kind === "event") { lists.events.push({ source, path }); }
    });
}

/** Sets the developer's unit and description for a field; empty values are removed. */
export function withFieldContext(summary: DataSummary, source: string, path: string, unit: string, description: string): DataSummary {
    requireField(summary, source, path);
    const trimmedUnit = unit.trim(), trimmedDescription = description.trim();
    if (trimmedUnit.length > 100 || trimmedDescription.length > 1000) { throw new Error("Keep units under 100 and descriptions under 1,000 characters."); }
    return updateDecisions(summary, lists => {
        lists.fieldContext = lists.fieldContext.filter(item => item.source !== source || item.path !== path);
        if (trimmedUnit || trimmedDescription) {
            lists.fieldContext.push({ source, path, ...(trimmedUnit ? { unit: trimmedUnit } : {}), ...(trimmedDescription ? { description: trimmedDescription } : {}) });
        }
    });
}

/**
 * Replaces the developer's device types. Every shape belongs to exactly one group; single-shape groups that keep their
 * default name and have no title, description or model ID of their own are not decisions and are dropped.
 */
export function withDeviceTypes(summary: DataSummary, groups: DeviceTypeDecision[]): DataSummary {
    const index = new Map(summary.entityShapes.map((shape, position) => [shape.Shape, position]));
    const defaults = new Map(deviceTypeGroups({ ...summary, decisions: undefined }).map(group => [summary.entityShapes[group.shapes[0]].Shape, group.name]));
    const seen = new Set<string>(), names = new Set<string>(), ids = new Set<string>();
    const kept: DeviceTypeDecision[] = [];
    for (const group of groups) {
        const name = group.name.trim();
        if (!name || name.length > 100) { throw new Error("Device type names must have 1 to 100 characters."); }
        if (names.has(name.toLowerCase())) { throw new Error("Device type names must be unique."); }
        names.add(name.toLowerCase());
        if (!group.shapes.length || group.shapes.some(shape => !index.has(shape) || seen.has(shape))) {
            throw new Error("Each device type needs existing shapes, and each shape can belong to one device type only.");
        }
        group.shapes.forEach(shape => seen.add(shape));
        const title = group.title?.trim() || "", description = group.description?.trim() || "", id = group.id?.trim() || "";
        if (title.length > 200 || description.length > 2000) { throw new Error("Keep device type titles under 200 and descriptions under 2,000 characters."); }
        if (id && (id.length > 300 || !isAbsoluteModelId(id))) { throw new Error("A model ID must be an absolute URI without spaces, for example urn:contoso:models:pump:1."); }
        if (id && ids.has(id.toLowerCase())) { throw new Error(`The model ID ${id} is already used by another device type. Each device type needs its own ID.`); }
        if (id) { ids.add(id.toLowerCase()); }
        const shapes = [...group.shapes].sort((a, b) => index.get(a) - index.get(b));
        if (shapes.length === 1 && name === defaults.get(shapes[0]) && !title && !description && !id) { continue; }
        kept.push({ name, shapes, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(id ? { id } : {}) });
    }
    return updateDecisions(summary, lists => { lists.deviceTypes = kept; });
}

/** Copies decisions to a newly imported summary, keeping only those that still match its fields and shapes. */
export function carryDecisions(next: DataSummary, decisions: SummaryDecisions | undefined): { summary: DataSummary; dropped: number } {
    if (!decisions) { return { summary: next, dropped: 0 }; }
    const fields = new Set(next.fieldReport.map(row => JSON.stringify([row.Source, row.Path])));
    const shapes = new Set(next.entityShapes.map(shape => shape.Shape));
    let dropped = 0;
    const keep = <T extends { source: string; path: string }>(items: T[] = []): T[] => items.filter(item => {
        const ok = fields.has(JSON.stringify([item.source, item.path]));
        if (!ok) { dropped++; }
        return ok;
    });
    const summary = updateDecisions(next, lists => {
        lists.classifications = keep(decisions.classifications);
        lists.fieldContext = keep(decisions.fieldContext);
        lists.instructions = decisions.instructions || "";
        lists.nullable = keep(decisions.nullable);
        lists.events = keep(decisions.events);
        lists.deviceTypes = (decisions.deviceTypes || []).map(group => ({ ...group, shapes: group.shapes.filter(shape => shapes.has(shape)) }))
            .filter(group => {
                const ok = group.shapes.length > 0;
                if (!ok) { dropped++; }
                return ok;
            });
    });
    return { summary, dropped };
}

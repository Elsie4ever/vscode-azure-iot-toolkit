// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Messages between the Device Data Summary editor and its webview (resources/wot/summary-view/main.js).

import { isObject } from "../detect";
import { instructionsMaxLength } from "../summary/decisions";
import { DeviceTypeDecision, FieldClass, fieldClasses } from "../summary/model";
import { SummaryView } from "../summary/view";
import { FileDrop, parseFileDrop, text } from "./parse";

/** Messages the webview may send; anything else is ignored. */
export type SummaryEditorRequest =
    | { type: "ready" }
    | { type: "classify"; source: string; path: string; value: FieldClass | null }
    | { type: "setIncluded"; source: string; path: string; included: boolean }
    | { type: "setContext"; source: string; path: string; unit: string; description: string }
    | { type: "setDeviceTypes"; groups: DeviceTypeDecision[] }
    | { type: "setInstructions"; text: string }
    | { type: "setNullable"; source: string; path: string; allowed: boolean }
    | { type: "setAffordance"; source: string; path: string; kind: "property" | "event" }
    | { type: "generate"; copilot: boolean }
    | { type: "addSamples" }
    | { type: "copyQuery" }
    | { type: "openText" }
    | { type: "copyTwinQuery"; devices: string[] }
    | { type: "exactRanges" }
    | { type: "importStatistics" }
    | { type: "pasteRows" }
    | FileDrop;

/** Messages the extension sends: the view to render, why it cannot be shown, or a tab and field to show. */
export type SummaryEditorUpdate =
    | { type: "view"; view: SummaryView }
    | { type: "error"; message: string }
    | { type: "show"; tab?: string; selected?: string; text?: string };

export function parseSummaryEditorRequest(value: unknown): SummaryEditorRequest | undefined {
    if (!isObject(value)) { return undefined; }
    if (["ready", "openText", "addSamples", "copyQuery", "exactRanges", "importStatistics", "pasteRows"].includes(value.type as string)) {
        return { type: value.type as "ready" };
    }
    if (value.type === "copyTwinQuery" && Array.isArray(value.devices) && value.devices.length <= 1000 && value.devices.every((id) => text(id, 256))) {
        return { type: "copyTwinQuery", devices: value.devices as string[] };
    }
    const drop = parseFileDrop(value);
    if (drop) { return drop; }
    if (value.type === "generate" && typeof value.copilot === "boolean") { return { type: "generate", copilot: value.copilot }; }
    if (value.type === "classify" && text(value.source, 200) && text(value.path, 2000) &&
        (value.value === null || fieldClasses.includes(value.value as FieldClass))) {
        return { type: "classify", source: value.source, path: value.path, value: value.value as FieldClass | null };
    }
    if (value.type === "setIncluded" && text(value.source, 200) && text(value.path, 2000) && typeof value.included === "boolean") {
        return { type: "setIncluded", source: value.source, path: value.path, included: value.included };
    }
    if (value.type === "setContext" && text(value.source, 200) && text(value.path, 2000) && text(value.unit, 100) && text(value.description, 1000)) {
        return { type: "setContext", source: value.source, path: value.path, unit: value.unit, description: value.description };
    }
    if (value.type === "setInstructions" && text(value.text, instructionsMaxLength)) { return { type: "setInstructions", text: value.text }; }
    if (value.type === "setNullable" && text(value.source, 200) && text(value.path, 2000) && typeof value.allowed === "boolean") {
        return { type: "setNullable", source: value.source, path: value.path, allowed: value.allowed };
    }
    if (value.type === "setAffordance" && text(value.source, 200) && text(value.path, 2000) && (value.kind === "property" || value.kind === "event")) {
        return { type: "setAffordance", source: value.source, path: value.path, kind: value.kind };
    }
    const optional = (item: unknown, max: number): boolean => item === undefined || text(item, max);
    if (value.type === "setDeviceTypes" && Array.isArray(value.groups) && value.groups.length <= 512 && value.groups.every((group) =>
        isObject(group) && text(group.name, 100) && Array.isArray(group.shapes) && group.shapes.length <= 512 &&
        group.shapes.every((shape) => text(shape, 1024 * 1024)) && optional(group.title, 200) && optional(group.description, 2000) && optional(group.id, 300))) {
        return { type: "setDeviceTypes", groups: (value.groups as DeviceTypeDecision[]).map((group) => ({ name: group.name, shapes: [...group.shapes],
            ...(group.title !== undefined ? { title: group.title } : {}), ...(group.description !== undefined ? { description: group.description } : {}),
            ...(group.id !== undefined ? { id: group.id } : {}) })) };
    }
    return undefined;
}

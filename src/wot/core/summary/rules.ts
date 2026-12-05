// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Authoring rules shared by the summary editor and model generation: how fields are categorized, what the developer
// decided about them, how devices form device types, and the default names and IDs of their models.

import { DataSummary, FieldClass } from "./model";

/** A lowercase, hyphenated identifier segment ("Industrial Pump" → "industrial-pump"). */
export const slug = (value: string): string => value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "device";
/** The ID a device type's main model gets when the developer gives none. */
export function defaultModelId(org: string, file: string): string {
    return `urn:${slug(org)}:do:model:${file.replace(/\.tm\.json$/i, "")}:1`;
}
/** The file name a device type's main model gets (before making it unique among the drafts). */
export function modelFileStem(name: string): string {
    return slug(name).slice(0, 140).replace(/-$/, "");
}
/** Rule-based category used by deterministic drafts and shown before generation; uses names and summary evidence. */
export function ruleClass(summary: DataSummary, source: string, path: string): FieldClass {
    const name = path.split("/").pop().toLowerCase();
    if (source === "measurement" && /^(timestamp|messagetimestamp|sequence|sequencenumber|messageid)$/.test(name)) { return "message-metadata"; }
    // Fields that label or version the message itself (for example messageType, schemaVersion) describe the message, not the device.
    if (source === "measurement" && !path.includes("/") && (/^(?:message|msg|event|record|payload|data)[_-]?type$/i.test(name) ||
        /^(?:schema|message|payload)[_-]?version$/i.test(name) || summary.messageShapes.some(row => row.Discriminator === path))) {
        return "message-metadata";
    }
    if (/^(serialnumber|serialno|deviceid|devicename|assetid|assettag|macaddress|imei|iccid|ipaddress|hostname)$/.test(name)) { return "identity"; }
    if (/^(uptime|totalmessagessent|chargecycles|counter)$/.test(name)) { return "counter"; }
    if (/firmware|customer|warranty|location|tags|install|maintenance/.test(name)) { return "metadata"; }
    // Text that never changes for a device but differs between devices (for example assetType, site) describes the device.
    if (source !== "desired" && summary.fieldReport.some(row => row.Source === source && row.Path === path && row.ObservedType === "string") &&
        summary.fieldDynamics?.some(row => row.Source === source && row.Path === path && row.ConstantPerDevice)) {
        return "metadata";
    }
    if (/signalstrength|diagnostic|error|batteryhealth/.test(name)) { return "diagnostic"; }
    return source === "desired" ? "setting" : source === "reported" ? "state" : "measurement";
}
/** The field value that names a shape (for example assetType = industrial-pump), when the import found one. */
export function shapeLabel(summary: DataSummary, position: number): { path: string; value: string } | undefined {
    const found = summary.local?.shapeLabels?.find(item => item.Shape === summary.entityShapes[position]?.Shape);
    return found && { path: found.Path, value: found.Value };
}
export function developerClass(summary: DataSummary, source: string, path: string): FieldClass | undefined {
    return summary.decisions?.classifications?.find(item => item.source === source && item.path === path)?.class;
}
export function developerContext(summary: DataSummary, source: string, path: string): { unit?: string; description?: string } | undefined {
    const found = summary.decisions?.fieldContext?.find(item => item.source === source && item.path === path);
    return found && { ...(found.unit?.trim() ? { unit: found.unit.trim() } : {}), ...(found.description?.trim() ? { description: found.description.trim() } : {}) };
}
/** True when telemetry sent null for the field. Twin null is never a value: it removes the property. */
export function observedNull(summary: DataSummary, source: string, path: string): boolean {
    return source === "measurement" && summary.fieldReport.some(row => row.Source === source && row.Path === path &&
        row.ObservedType.split(/\s*\|\s*/).includes("null"));
}
/** Whether the field's schema allows null: the developer's choice, otherwise whether telemetry sent null. */
export function allowsNull(summary: DataSummary, source: string, path: string): boolean {
    return summary.decisions?.nullable?.find(item => item.source === source && item.path === path)?.allowed ?? observedNull(summary, source, path);
}
/** True when the developer chose to model this telemetry field as an event instead of a property. */
export function isEvent(summary: DataSummary, source: string, path: string): boolean {
    return source === "measurement" && !!summary.decisions?.events?.some(item => item.source === source && item.path === path);
}
/**
 * Whether Copilot may see the field's sample values. Values of fields that identify a device or describe its owner
 * (Identity and Metadata, such as serialNumber or customer) are not sent; a type field that names device types is.
 */
export function samplesShared(summary: DataSummary, source: string, path: string): boolean {
    const category = developerClass(summary, source, path) || ruleClass(summary, source, path);
    return category !== "identity" && (category !== "metadata" || !!summary.local?.shapeLabels?.some(label => label.Source === source && label.Path === path));
}
export interface DeviceTypeGroup { name: string; shapes: number[]; decided: boolean; title?: string; description?: string; id?: string; }
/** Device types to draft: the developer's groups (by shape signature) first, every other shape on its own. */
export function deviceTypeGroups(summary: DataSummary): DeviceTypeGroup[] {
    const index = new Map(summary.entityShapes.map((shape, position) => [shape.Shape, position]));
    const groups: DeviceTypeGroup[] = [];
    const used = new Set<number>();
    for (const group of summary.decisions?.deviceTypes || []) {
        const shapes = group.shapes.map(shape => index.get(shape)).filter((position): position is number => position !== undefined && !used.has(position))
            .sort((a, b) => a - b);
        if (!shapes.length) { continue; }
        shapes.forEach(position => used.add(position));
        groups.push({ name: group.name.trim(), shapes, decided: true, ...(group.title?.trim() ? { title: group.title.trim() } : {}),
            ...(group.description?.trim() ? { description: group.description.trim() } : {}), ...(group.id?.trim() ? { id: group.id.trim() } : {}) });
    }
    const names = new Set(groups.map(group => group.name.toLowerCase()));
    summary.entityShapes.forEach((_shape, position) => {
        if (used.has(position)) { return; }
        let name = shapeLabel(summary, position)?.value || `Device ${position + 1}`;
        while (names.has(name.toLowerCase())) { name += ` (${position + 1})`; }
        names.add(name.toLowerCase());
        groups.push({ name, shapes: [position], decided: false });
    });
    return groups.sort((a, b) => a.shapes[0] - b.shapes[0]);
}

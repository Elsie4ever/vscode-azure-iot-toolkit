// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Exact ranges: results of the statistics query (min, max and count per device and numeric field over all data),
// stored with the summary so the editor and the physical-limit check are not limited to the sample.

import { isObject } from "../detect";
import { DataSummary } from "./model";

export type ExactRange = NonNullable<NonNullable<DataSummary["local"]>["exactRanges"]>[number];
export interface ExactImport { summary: DataSummary; fields: number; devices: number; ignored: number; }

const finite = (value: unknown): number | undefined => {
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.replace(/,/g, "")) : NaN;
    return Number.isFinite(number) ? number : undefined;
};

/**
 * Adds statistics query rows to the summary. Rows for fields the summary does not have, or (for sample imports) devices
 * it does not know, are ignored and counted. Earlier exact ranges are replaced.
 */
export function withExactRanges(summary: DataSummary, rows: unknown[]): ExactImport {
    const fields = new Set(summary.fieldReport.map((row) => JSON.stringify([row.Source, row.Path])));
    const entities = summary.local?.origin === "samples" ? new Map(summary.local.entities.map((entity) => [entity.id, entity.shape])) : undefined;
    const shapeIndex = new Map(summary.entityShapes.map((row, index) => [row.Shape, index]));
    const totals = new Map<string, { source: string; path: string; min: number; max: number; count: number;
        shapes: Map<number, { min: number; max: number; count: number }> }>();
    const devices = new Set<string>();
    let ignored = 0;
    for (const row of rows) {
        if (!isObject(row)) { ignored++; continue; }
        const id = String(row.EntityId ?? "").trim(), source = String(row.Source ?? ""), path = String(row.Path ?? "");
        const min = finite(row.Min), max = finite(row.Max), count = finite(row.Count);
        const key = JSON.stringify([source, path]);
        if (!id || min === undefined || max === undefined || count === undefined || min > max || count < 1 || !fields.has(key) ||
            entities && !entities.has(id)) { ignored++; continue; }
        devices.add(id);
        const total = totals.get(key) || { source, path, min, max, count: 0, shapes: new Map() };
        total.min = Math.min(total.min, min); total.max = Math.max(total.max, max); total.count += count;
        const shape = entities ? shapeIndex.get(entities.get(id)) : undefined;
        if (shape !== undefined) {
            const item = total.shapes.get(shape) || { min, max, count: 0 };
            item.min = Math.min(item.min, min); item.max = Math.max(item.max, max); item.count += count;
            total.shapes.set(shape, item);
        }
        totals.set(key, total);
    }
    if (!totals.size) { throw new Error("None of the rows match this summary's numeric fields and devices. Run the statistics query copied from this summary."); }
    const exactRanges: ExactRange[] = [...totals.values()].sort((a, b) => a.source < b.source ? -1 : a.source > b.source ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
        .map((item) => ({ Source: item.source, Path: item.path, Min: item.min, Max: item.max, Count: item.count,
            ...(item.shapes.size > 1 ? { byShape: [...item.shapes].sort(([a], [b]) => a - b).map(([shape, value]) => ({ shape, ...value })) } : {}) }));
    const local: NonNullable<DataSummary["local"]> = { ...(summary.local || { version: 1, origin: "kusto", membershipComplete: false, files: [], warnings: [],
        entities: [], relatedShapes: [], fields: [], componentMode: "submodels" }), exactRanges };
    return { summary: { ...summary, local }, fields: exactRanges.length, devices: devices.size, ignored };
}

/** The exact range of a field, when the statistics query was imported. */
export function exactRange(summary: DataSummary, source: string, path: string): ExactRange | undefined {
    return summary.local?.exactRanges?.find((row) => row.Source === source && row.Path === path);
}

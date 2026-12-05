// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Messages between the Get device data page and its webview (resources/wot/get-data/main.js).

import { isObject } from "../detect";
import { FileDrop, parseFileDrop, text } from "./parse";

/** The developer's tables and limits for the Fabric export query. */
export interface ExportSettings { telemetry: string; twin: string; days: number; devices: number; }
/** A file or pasted rows ready to summarize; `detail` is the row count and data kinds shown to the developer. */
export interface SampleSourceState { label: string; detail: string; hasTelemetry: boolean; hasTwin: boolean; }

/** Messages the webview may send; anything else is ignored. */
export type GetDataRequest =
    | { type: "ready" | "copyQuery" | "browse" | "paste" | "create" | "openAccelerator" }
    | { type: "setOptions"; options: ExportSettings }
    | { type: "remove"; index: number }
    | FileDrop;

/** The page state the extension sends after every change. */
export interface GetDataUpdate { type: "state"; options: ExportSettings; busy: string; sources: SampleSourceState[]; }

export function parseGetDataRequest(value: unknown): GetDataRequest | undefined {
    if (!isObject(value)) { return undefined; }
    if (["ready", "copyQuery", "browse", "paste", "create", "openAccelerator"].includes(value.type as string)) { return { type: value.type as "ready" }; }
    if (value.type === "setOptions" && isObject(value.options)) {
        const options = value.options;
        const whole = (item: unknown, max: number): item is number => typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= max;
        if (text(options.telemetry, 256) && text(options.twin, 256) && whole(options.days, 365) && whole(options.devices, 10000)) {
            return { type: "setOptions", options: { telemetry: options.telemetry.trim(), twin: options.twin.trim(), days: options.days, devices: options.devices } };
        }
    }
    const drop = parseFileDrop(value);
    if (drop) { return drop; }
    if (value.type === "remove" && typeof value.index === "number" && Number.isInteger(value.index) && value.index >= 0) { return { type: "remove", index: value.index }; }
    return undefined;
}

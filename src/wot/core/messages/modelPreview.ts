// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Messages between the Thing Model preview and its webview (resources/wot/model-preview/main.js).

import { isObject } from "../detect";
import { ModelPreview } from "../preview";

/** Messages the webview may send: it is ready, or the developer chose a property to show in its model file. */
export type ModelPreviewRequest = { type: "ready" } | { type: "reveal"; file: string; pointer: string };
export interface ModelPreviewUpdate { type: "preview"; preview: ModelPreview; }

export function parseModelPreviewRequest(value: unknown): ModelPreviewRequest | undefined {
    if (!isObject(value)) { return undefined; }
    if (value.type === "ready") { return { type: "ready" }; }
    if (value.type === "reveal" && typeof value.file === "string" && typeof value.pointer === "string" && value.pointer.startsWith("/properties/") && value.pointer.length < 2000) {
        return { type: "reveal", file: value.file, pointer: value.pointer };
    }
    return undefined;
}

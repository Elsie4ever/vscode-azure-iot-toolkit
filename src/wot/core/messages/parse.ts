// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Webview messages are untrusted: each page's parser accepts only the shapes and sizes below and ignores everything else.

import { JsonObject } from "../detect";

export const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

/** Files dropped on a page: local file URIs (from the Explorer), or the text of a file dragged from outside VS Code. */
export type FileDrop = { type: "dropUris"; uris: string[] } | { type: "dropText"; name: string; text: string };

export function parseFileDrop(value: JsonObject): FileDrop | undefined {
    if (value.type === "dropUris" && Array.isArray(value.uris) && value.uris.length <= 100 && value.uris.every((uri) => text(uri, 4096))) {
        return { type: "dropUris", uris: value.uris as string[] };
    }
    if (value.type === "dropText" && text(value.name, 260) && text(value.text, 50 * 1024 * 1024)) { return { type: "dropText", name: value.name, text: value.text }; }
    return undefined;
}

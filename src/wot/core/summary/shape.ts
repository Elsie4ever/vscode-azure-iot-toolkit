// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

/**
 * A field layout signature is "source:path:types|source:path:types|…". When devices send the same fields but report
 * different values of a type field (for example assetType), the value is added after "||" (as "source:path=value") so
 * they become separate layouts and so separate device types.
 */
export interface ShapeSplit { source: string; path: string; value: string; }

const separator = "||";

/** The "source:path:types" tokens of a layout signature, without its split value. */
export function shapeTokens(shape: string): string[] {
    const index = shape.indexOf(separator);
    return (index < 0 ? shape : shape.slice(0, index)).split("|").filter(Boolean);
}

/** The type field value that separates this layout from others with the same fields, if any. */
export function shapeSplit(shape: string): ShapeSplit | undefined {
    const index = shape.indexOf(separator);
    if (index < 0) { return undefined; }
    const text = shape.slice(index + separator.length);
    const colon = text.indexOf(":"), equals = text.lastIndexOf("=");
    return colon > 0 && equals > colon ? { source: text.slice(0, colon), path: text.slice(colon + 1, equals), value: text.slice(equals + 1) } : undefined;
}

export function splitShape(fields: string, split: ShapeSplit): string {
    return `${fields}${separator}${split.source}:${split.path}=${split.value}`;
}

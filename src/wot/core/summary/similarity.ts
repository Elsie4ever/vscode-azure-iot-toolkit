// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

export function jaccard(left: Set<string>, right: Set<string>): number {
    if (!left.size && !right.size) {
        return 1;
    }
    let intersection = 0;
    left.forEach((field) => { if (right.has(field)) { intersection++; } });
    return intersection / (left.size + right.size - intersection);
}
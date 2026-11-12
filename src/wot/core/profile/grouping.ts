// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

export interface DeviceFieldSet {
    key: string;
    fields: Set<string>;
    identified: boolean;
}

export function jaccard(left: Set<string>, right: Set<string>): number {
    if (!left.size && !right.size) {
        return 1;
    }
    let intersection = 0;
    left.forEach((field) => { if (right.has(field)) { intersection++; } });
    return intersection / (left.size + right.size - intersection);
}

export function suggestGroups(devices: DeviceFieldSet[], threshold: number, maxDistinctSets = 128): string[][] {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
        throw new Error("Group similarity threshold must be between 0 and 1.");
    }
    const exact = new Map<string, DeviceFieldSet[]>();
    for (const device of [...devices].sort((a, b) => a.key.localeCompare(b.key))) {
        const signature = (device.identified ? "device:" : "unidentified:") + JSON.stringify([...device.fields].sort());
        const group = exact.get(signature);
        if (group) {
            group.push(device);
        } else {
            exact.set(signature, [device]);
        }
    }
    if (exact.size > maxDistinctSets) {
        throw new Error(`Telemetry exceeds the ${maxDistinctSets} distinct device field-set limit. Use a smaller sample.`);
    }
    const groups = [...exact.values()].map((members) => ({ members, representatives: [members[0]] }));
    const neighbors = new Map<string, Set<string>>();
    for (const left of groups) {
        const a = left.representatives[0];
        const similar = new Set<string>();
        for (const right of groups) {
            const b = right.representatives[0];
            if (a.identified && b.identified && jaccard(a.fields, b.fields) >= threshold) {
                similar.add(b.key);
            }
        }
        neighbors.set(a.key, similar);
    }
    let merged = true;
    while (merged) {
        merged = false;
        for (let left = 0; left < groups.length && !merged; left++) {
            for (let right = left + 1; right < groups.length; right++) {
                // Complete-link prevents a chain of individually similar devices joining dissimilar endpoints.
                const similar = groups[left].representatives.every((a) => groups[right].representatives.every((b) =>
                    neighbors.get(a.key).has(b.key)));
                if (similar) {
                    groups[left].members.push(...groups[right].members);
                    groups[left].representatives.push(...groups[right].representatives);
                    groups.splice(right, 1);
                    merged = true;
                    break;
                }
            }
        }
    }
    return groups.map((group) => group.members.map((device) => device.key));
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { DeviceProfile, FieldProfile, ProfileGroup, TelemetryProfile } from "./model";
import { categorizeField } from "./statistics";

export interface GroupAssignment {
    name: string;
    members: string[];
}

export function deviceKey(device: DeviceProfile): string {
    return device.deviceId === undefined ? "unidentified" : `device:${device.deviceId}`;
}

export function groupMembers(group: ProfileGroup): string[] {
    return [...group.deviceIds.map((id) => `device:${id}`), ...(group.includesUnidentified ? ["unidentified"] : [])];
}

function decisions(field: FieldProfile): Pick<FieldProfile, "include" | "category" | "enumConfirmed" | "shared" | "notes"> {
    return { include: field.include, category: field.category, enumConfirmed: field.enumConfirmed, shared: field.shared, notes: field.notes };
}

function aggregate(fields: FieldProfile[], messages: number, deviceCount: number): FieldProfile {
    const first = fields[0];
    const types: FieldProfile["types"] = {};
    for (const field of fields) {
        for (const [type, count] of Object.entries(field.types)) {
            types[type] = (types[type] || 0) + count;
        }
    }
    const observations = fields.reduce((sum, field) => sum + field.observations, 0);
    const present = fields.reduce((sum, field) => sum + field.messagesWithField, 0);
    const devices = fields.reduce((sum, field) => sum + field.devicesWithField, 0);
    const strings = new Map<string, number>();
    for (const field of fields) {
        field.topValues.forEach(({ value, count }) => strings.set(value, (strings.get(value) || 0) + count));
    }
    const completeStrings = types.string === observations &&
        fields.every((field) => !field.distinctCountCapped && field.distinctCount === field.topValues.length);
    const numerics = fields.flatMap((field) => field.numeric ? [field.numeric] : []);
    const numeric = numerics.length ? {
        count: numerics.reduce((sum, item) => sum + item.count, 0),
        minimum: Math.min(...numerics.map((item) => item.minimum)), maximum: Math.max(...numerics.map((item) => item.maximum)),
        integerOnly: numerics.every((item) => item.integerOnly),
        monotonicDevices: numerics.reduce((sum, item) => sum + item.monotonicDevices, 0),
        sequenceDevices: numerics.reduce((sum, item) => sum + item.sequenceDevices, 0),
    } : undefined;
    const booleanOnly = types.boolean === observations;
    const trueCount = fields.reduce((sum, field) => sum + (field.trueRatio || 0) * (field.types.boolean || 0), 0);
    const trueRatio = types.boolean ? trueCount / types.boolean : undefined;
    const constantNumeric = numeric?.count === observations && numeric.minimum === numeric.maximum;
    const constant = completeStrings ? strings.size === 1 : booleanOnly ? trueRatio === 0 || trueRatio === 1 : constantNumeric;
    const exact = completeStrings || booleanOnly || constantNumeric;
    const distinctCount = completeStrings ? strings.size : booleanOnly ? (constant ? 1 : 2) :
        constantNumeric ? 1 : Math.max(...fields.map((field) => field.distinctCount));
    return categorizeField({
        ...first, types, observations, messagesWithField: present, messagePresence: messages ? present / messages : 0,
        devicesWithField: devices, devicePresence: deviceCount ? devices / deviceCount : 0,
        mixedTypes: new Set(Object.keys(types).map((type) => type === "integer" ? "number" : type)).size > 1,
        constant: !!constant, distinctCount, distinctCountCapped: !exact,
        valuesTruncated: fields.some((field) => field.valuesTruncated),
        topValues: [...strings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([value, count]) => ({ value, count })),
        enumCandidate: completeStrings && strings.size >= 2 && strings.size <= 8 && observations >= 20 && strings.size / observations <= 0.2,
        format: fields.every((field) => field.format === first.format) ? first.format : undefined,
        numeric, trueRatio, enumConfirmed: false,
    });
}

export function regroupProfile(profile: TelemetryProfile, assignments: GroupAssignment[]): TelemetryProfile {
    const devices = new Map(profile.devices.map((device) => [deviceKey(device), device]));
    const assigned = new Set<string>();
    const names = new Set<string>();
    const groups = assignments.map(({ name, members }) => {
        if (!name.trim() || names.has(name.trim()) || !members.length) {
            throw new Error("Every device type needs a unique non-empty name and at least one device.");
        }
        names.add(name.trim());
        const selected = members.map((member) => {
            if (!devices.has(member) || assigned.has(member)) {
                throw new Error("Each observed device must belong to exactly one device type.");
            }
            assigned.add(member);
            return devices.get(member);
        });
        const messages = selected.reduce((sum, device) => sum + device.messages, 0);
        const ids = selected.flatMap((device) => device.deviceId === undefined ? [] : [device.deviceId]).sort();
        const old = profile.groups.find((group) => {
            const previous = groupMembers(group);
            return previous.length === members.length && previous.every((key) => members.includes(key));
        });
        const byField = new Map<string, FieldProfile[]>();
        selected.forEach((device) => device.fields.forEach((field) => {
            const fields = byField.get(field.key) || [];
            fields.push(field);
            byField.set(field.key, fields);
        }));
        const previousFields = new Map<string, FieldProfile>();
        profile.groups.filter((group) => groupMembers(group).some((member) => members.includes(member))).forEach((group) => {
            group.fields.forEach((field) => {
                if (!previousFields.has(field.key)) { previousFields.set(field.key, field); }
            });
        });
        const fields = old ? old.fields.map((field) => ({ ...field })) : [...byField].map(([key, values]) => {
            const field = aggregate(values, messages, ids.length);
            const previous = previousFields.get(key);
            return previous ? { ...field, ...decisions(previous) } : field;
        }).sort((a, b) => a.key.localeCompare(b.key));
        return { name: name.trim(), deviceIds: ids, includesUnidentified: members.includes("unidentified"), messages, fields };
    });
    if (assigned.size !== devices.size) {
        throw new Error("Every observed device must be assigned to a device type.");
    }
    const shared = groups.length > 1 ? groups[0].fields.filter((field) =>
        field.source === "payload" && groups.every((group) => group.fields.some((item) => item.key === field.key))).map((field) => field.key) : [];
    return { ...profile, groups, sharedFields: shared, warnings: [...new Set([...profile.warnings,
        "After regrouping, distinct counts and top-value counts can be conservative lower bounds; re-profile the samples for fresh automatic groups.",
        "Review merged field decisions: conflicts use the first source group's choice."])] };
}

export function restoreReview(fresh: TelemetryProfile, previous: TelemetryProfile): TelemetryProfile {
    const remaining = new Set(fresh.devices.map(deviceKey));
    const assignments: GroupAssignment[] = [];
    for (const group of [...previous.groups, ...fresh.groups]) {
        const members = groupMembers(group).filter((key) => remaining.has(key));
        if (members.length) {
            let name = group.name;
            while (assignments.some((item) => item.name === name)) {
                name += "-new";
            }
            assignments.push({ name, members });
            members.forEach((key) => remaining.delete(key));
        }
    }
    const restored = regroupProfile(fresh, assignments);
    restored.groups.forEach((group) => {
        const old = previous.groups.find((candidate) => candidate.name === group.name);
        group.fields.forEach((field) => {
            const saved = old?.fields.find((item) => item.key === field.key);
            if (saved) {
                Object.assign(field, decisions(saved));
                const values = (item: FieldProfile) => JSON.stringify(item.topValues.map((value) => value.value).sort());
                if (field.enumConfirmed && (!field.enumCandidate || values(field) !== values(saved))) {
                    field.enumConfirmed = false;
                    restored.warnings.push("A previously confirmed enum changed or is no longer a candidate. Review and confirm its values again.");
                }
            }
        });
    });
    return restored;
}

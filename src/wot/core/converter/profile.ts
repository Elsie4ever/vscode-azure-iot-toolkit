// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject, JsonObject, wotContext } from "../detect";
import { FieldProfile, ProfileGroup } from "../profile/model";
import { isAbsoluteModelId, ModelValidator } from "../validate";
import { Conversion } from "./convert";

function included(field: FieldProfile): boolean {
    return field.include;
}

export function convertProfileGroup(group: ProfileGroup, id: string, validate: ModelValidator): Conversion | undefined {
    if (!isAbsoluteModelId(id)) {
        throw new Error("Supply a concrete absolute Thing Model ID.");
    }
    if (!group.name.trim()) {
        throw new Error("Device types need non-empty names before generation.");
    }
    const selected = group.fields.filter(included);
    if (!selected.length) {
        return;
    }
    const model: JsonObject = { "@context": wotContext, "@type": "tm:ThingModel", id, title: group.name, version: { model: "1.0.0" } };
    const result: Conversion = {
        sourceKind: "profile", model, fields: [], mappings: [], source: { fields: [] },
        report: { droppedFields: [], unsupported: [], needsInput: [] },
    };
    group.fields.filter((field) => !included(field)).forEach((field) =>
        result.report.droppedFields.push({ field: field.key, reason: "Excluded in the reviewed profile." }));
    const events = selected.filter((field) => field.category === "event" && !selected.some((parent) =>
        parent.category === "event" && parent.source === field.source && field.path.startsWith(parent.path + "/")));

    function schemaFor(fieldPath: string, source: FieldProfile["source"], affordanceRoot: string): JsonObject {
        const field = group.fields.find((item) => item.path === fieldPath && item.source === source);
        const descendants = selected.filter((item) => item.source === source && item.path.startsWith(fieldPath + "/") &&
            !events.some((event) => event.source === source && event.path !== affordanceRoot &&
                (item.path === event.path || item.path.startsWith(event.path + "/"))));
        const types = field ? Object.keys(field.types).filter((type) => !(type === "integer" && field.types.number)) :
            descendants.some((item) => item.path.slice(fieldPath.length + 1).split("/")[0] === "0") ? ["array"] : ["object"];
        if (!types.length) {
            throw new Error("An included field has no observed JSON type.");
        }
        function ofType(type: string): JsonObject {
            const schema: JsonObject = { type };
            if (type === "object") {
                const names = new Set(descendants.map((item) => item.path.slice(fieldPath.length + 1).split("/")[0]));
                const properties: JsonObject = Object.create(null);
                for (const name of names) {
                    properties[name.replace(/~1/g, "/").replace(/~0/g, "~")] = schemaFor(`${fieldPath}/${name}`, source, affordanceRoot);
                }
                schema.properties = properties;
            } else if (type === "array") {
                if (descendants.some((item) => item.path.startsWith(`${fieldPath}/0`))) {
                    schema.items = schemaFor(`${fieldPath}/0`, source, affordanceRoot);
                } else {
                    schema.items = {};
                    result.report.needsInput.push({ field: `${source}:${fieldPath}`, reason: "No included array item schema; review the item type." });
                }
            } else if (type === "string" && field?.format) {
                schema.format = field.format;
            }
            return schema;
        }
        const schema = types.length === 1 ? ofType(types[0]) : { oneOf: types.map(ofType) };
        if (field?.enumConfirmed && field.include) {
            if (!field.enumCandidate || field.distinctCountCapped || field.distinctCount !== field.topValues.length ||
                field.types.string !== field.observations) {
                throw new Error("A confirmed enum needs a complete, uncapped set of observed string values. Review the field's enum confirmation.");
            }
            schema.enum = field.topValues.map((item) => item.value);
        }
        return schema;
    }

    const roots = new Map<string, { source: FieldProfile["source"]; path: string }>();
    for (const field of selected) {
        const event = events.find((item) => item.source === field.source && (item.path === field.path || field.path.startsWith(item.path + "/")));
        const root = event ? event.path : "/" + field.path.split("/")[1];
        roots.set(`${field.source}:${root}`, { source: field.source, path: root });
    }
    const used = new Set<string>();
    for (const [key, root] of roots) {
        const originalName = root.path.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~")).join(".");
        const name = root.source === "applicationProperty" ? `applicationProperty_${originalName}` : originalName;
        if (used.has(name)) {
            throw new Error("Included payload and application property names collide. Rename the conflicting field in the profile.");
        }
        used.add(name);
        const field = selected.find((item) => item.key === key);
        const data = schemaFor(root.path, root.source, root.path);
        const section = field?.category === "event" ? "events" : "properties";
        if (!isObject(model[section])) {
            model[section] = Object.create(null);
        }
        const container = model[section] as JsonObject;
        container[name] = section === "events" ? { data } : {
            ...data, readOnly: true, ...(field?.category === "measurement" ? { observable: true } : {}),
        };
        result.fields.push(key);
        result.mappings.push({ field: key, section, name });
        if (field?.category === "measurement") {
            result.report.needsInput.push({ field: key, reason: "Confirm measurement units and independently justified physical bounds." });
        }
    }
    result.source = { fields: selected.map((field) => ({
        path: field.path, source: field.source, types: Object.keys(field.types), presence: field.messagePresence,
        category: field.category, shared: field.shared, notes: field.notes,
        ...(field.format ? { format: field.format } : {}),
        ...(field.numeric ? { observedRange: { minimum: field.numeric.minimum, maximum: field.numeric.maximum } } : {}),
        ...(field.enumConfirmed ? { confirmedEnum: field.topValues.map((item) => item.value) } : {}),
    })) };
    const issues = validate(model);
    if (issues.length) {
        throw new Error(`The profile baseline is invalid: ${issues.map((issue) => `${issue.pointer}: ${issue.message}`).join("; ")}`);
    }
    return result;
}

export function profileModelStem(name: string): string {
    const stem = name.trim().replace(/[^a-z0-9._-]/gi, "-").replace(/^\.+|\.+$/g, "");
    if (!stem || stem.length > 200 || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) {
        throw new Error("Choose a device-type name that can be used as a model filename.");
    }
    return stem;
}

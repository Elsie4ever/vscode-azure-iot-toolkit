// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { isObject, JsonObject, wotContext } from "../detect";
import { Cancellation, checkCancellation, GenerationCancelled } from "../output";
import { exactRange } from "../summary/exact";
import { DataSummary, FieldClass, fieldClasses, FieldReportRow } from "../summary/model";
import { shapeTokens } from "../summary/shape";
import { isAbsoluteModelId, ModelValidator } from "../validate";
import { checkEnrichment, emptyEnrichment, Enrichment, fieldKey, mergeEnrichment, PromptField, promptFields, promptParts } from "./enrichment";

export { FieldClass } from "../summary/model";

export interface GenerationContext {
    org: string;
    confirmedTypes: string[];
    /** Free-text developer instructions, e.g. "add more properties"; empty when none were given. */
    instructions: string;
    includeDeviceNames: boolean;
}
export type Confidence = "high" | "medium" | "low";
export interface DeviceTypeDraft {
    name: string; description: string; shapes: string[]; deviceCount: number; confidence: Confidence; evidence: string;
    recommendation: {
        action: "create-new-model" | "assign-existing-type"; existingTypeId: string | null; mainModelFile: string; reason: string;
    };
}
export interface ModelDraft { file: string; deviceType: string; role: "main" | "component"; thingModel: JsonObject; }
export interface FieldClassification { deviceType: string; source: string; path: string; class: FieldClass; confidence: Confidence; }
export interface Interpretation {
    file: string; pointer: string; aspect: string; value: unknown; confidence: Confidence; evidence: string; alternatives: unknown[];
    /** Who chose the value: Copilot, the developer (a fact in the summary) or the extension's rules. */
    origin?: "copilot" | "developer" | "rules";
}
export interface Suggestion {
    file: string; pointer: string; kind: "range" | "enum" | "event" | "rename" | "exclude" | "include" | "duplicate" | "other";
    proposedValue: unknown; confidence: Confidence; rationale: string; evidence: string;
}
export interface ExcludedField { deviceType: string; source: string; path: string; class: FieldClass; reason: string; }
/** A property that is not in the data summary, added only because the developer's instructions asked for it. */
export interface RequestedAddition { file: string; pointer: string; instruction: string; rationale: string; }
export interface DoReply {
    deviceTypes: DeviceTypeDraft[]; models: ModelDraft[]; fieldClassifications: FieldClassification[];
    interpretations: Interpretation[]; suggestions: Suggestion[]; excluded: ExcludedField[]; questions: string[];
    requestedAdditions?: RequestedAddition[];
    /** Where each modeled property came from in the data (telemetry, twin reported or desired), or "added" for instructions. */
    fieldSources?: FieldSource[];
}
export interface FieldSource { file: string; pointer: string; source: string; }

const classes = fieldClasses;
const confidences: Confidence[] = ["high", "medium", "low"];
const forbidden = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "enum", "pattern",
    "const", "default", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "minProperties", "maxProperties",
    "required", "additionalProperties", "contains", "propertyNames", "additionalItems", "allOf", "not", "if", "then", "else",
    "dependentRequired", "dependentSchemas", "dependencies", "$ref", "$defs", "definitions", "minContains", "maxContains"]);
const forbiddenModel = new Set(["forms", "security", "securityDefinitions", "actions", "events"]);
/** The only constraints a draft may contain: high-confidence physical limits from Copilot, recorded as such. */
const limits = new Set(["minimum", "maximum"]);
const structural = new Set(["properties", "items", "oneOf", "anyOf", "readOnly", "writeOnly", "observable"]);
const fullEntityId = /urn:azureiot:adr:/i;
const own = (object: JsonObject, key: string): unknown => Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
const obj = (value: unknown): JsonObject => isObject(value) ? value : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const confidence = (value: unknown): value is Confidence => confidences.includes(value as Confidence);
const segment = (value: string): string => value.replace(/~/g, "~0").replace(/\//g, "~1");
const slug = (value: string): string => value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "device";
const title = (value: string): string => value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^./, s => s.toUpperCase());
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

function assertPrivate(textValue: string): void {
    if (fullEntityId.test(textValue)) { throw new Error("Prompt refused: full device identifiers are not permitted."); }
}
function usableType(id: string, context: GenerationContext): boolean {
    return context.confirmedTypes.includes(id) && !/^urn:example:/i.test(id) && !fullEntityId.test(id) && isAbsoluteModelId(id);
}
export function safeModelFile(value: unknown): value is string {
    return typeof value === "string" && /^[a-z0-9][a-z0-9._-]*\.tm\.json$/i.test(value) && value.length <= 180 &&
        !value.includes("..") && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

function cell(value: unknown): string {
    const rendered = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return rendered.replace(/\|/g, "\\|").replace(/[\r\n]/g, " ");
}
function table(rows: JsonObject[], columns: string[]): string[] {
    return ["| " + columns.join(" | ") + " |", "|" + columns.map(() => "---|").join(""),
        ...rows.map(row => "| " + columns.map(column => cell(row[column])).join(" | ") + " |")];
}
/** A bundled worked example that teaches summary semantics; it is never evidence for the developer's models. */
export interface ReferenceExample { notes: string; summary: DataSummary; }

/** The fields one prompt asks about: part `index` (0-based) of `count`. */
export interface PromptPart { fields: PromptField[]; index: number; count: number; }
/** A device type as Copilot sees it: fixed by the summary's device types, with its shapes and components. */
export interface DeviceTypeScope { name: string; shapes: string[]; devices: number; components: string[]; }

export function deviceTypeScopes(summary: DataSummary): DeviceTypeScope[] {
    return deviceTypeGroups(summary).map(group => {
        const keys = new Set<string>(), components = new Set<string>();
        for (const index of group.shapes) {
            for (const field of shapeFields(summary.entityShapes[index].Shape)) {
                keys.add(fieldKey(field.source, field.path));
                const component = componentFor(summary, field);
                if (component) { components.add(component); }
            }
        }
        return { name: group.name, shapes: group.shapes.map(index => `S${index + 1}`),
            devices: group.shapes.reduce((sum, index) => sum + summary.entityShapes[index].EntityCount, 0), components: [...components].sort() };
    });
}

interface RenderOptions { heading: string; label: string; context: GenerationContext; part?: PromptPart; }
/** Shared by the developer's summary and the reference example so both use exactly the same table format. */
function renderSummary(summary: DataSummary, { heading, label, context, part }: RenderOptions): string[] {
    const lines: string[] = [];
    const section = (name: string, rows: JsonObject[], columns: string[]): void => {
        lines.push("", `${heading} ${name}`, "", ...table(rows, columns), "");
    };
    const ids = new Map(promptFields(summary).map(field => [fieldKey(field.source, field.path), label === "S" ? field.id : label + field.id]));
    const wanted = part && new Set(part.fields.map(field => fieldKey(field.source, field.path)));
    const inPart = (row: { Source: string; Path: string }): boolean => !wanted || wanted.has(fieldKey(row.Source, row.Path));
    const shapeKeys = summary.entityShapes.map(row => new Set(shapeFields(row.Shape).map(field => fieldKey(field.source, field.path))));
    section("OVERVIEW", summary.overview.map(row => ({ ...row })),
        ["EventKind", "Observations", "Entities", "TypedEntities", "UntypedEntities", "EntityTypeIds"]);
    section("FIELDS", summary.fieldReport.filter(inPart).map(row => {
        const key = fieldKey(row.Source, row.Path);
        return { ...row, Id: ids.get(key), Shapes: shapeKeys.map((keys, index) => keys.has(key) ? `${label}${index + 1}` : "").filter(Boolean).join(", "),
            SampleValues: samplesShared(summary, row.Source, row.Path) ? row.SampleValues : ["(not shared)"],
            SuggestedClass: developerClass(summary, row.Source, row.Path) || ruleClass(summary, row.Source, row.Path) };
    }), ["Id", "Source", "Path", "ObservedType", "IntegerOnly", "EntityCoveragePct", "ObservationCoveragePct", "DistinctValues", "MinValue", "MaxValue",
        "SampleValues", "Shapes", "SuggestedClass"]);
    const dynamics = (summary.fieldDynamics || []).filter(inPart);
    if (dynamics.length) {
        section("FIELD DYNAMICS", dynamics.map(row => ({ ...row, Id: ids.get(fieldKey(row.Source, row.Path)) })),
            ["Id", "Source", "Path", "Transitions", "ChangeRatePct", "IncreasingPct", "DecreasingPct", "MedianIntervalSec", "TrueRatioPct",
                "AvgDistinctPerDevice", "MaxDistinctPerDevice", "ConstantPerDevice", "ConstantEverywhere", "MinLength", "MaxLength", "ArrayItemTypes"]);
    }
    const labelled = summary.entityShapes.some((_row, index) => shapeLabel(summary, index));
    const shapes = summary.entityShapes.map((row, index) => {
        const shape: JsonObject = { Shape: `${label}${index + 1}`, Devices: row.EntityCount, UntypedDevices: row.UntypedEntityCount,
            Observations: row.ObservationCount, FieldCount: row.FieldCount };
        if (context.includeDeviceNames) {
            shape.SampleDeviceNames = [...row.SampleTypedEntities, ...row.SampleUntypedEntities].map(id => id.split(":").pop()).sort().join(", ");
        }
        const named = shapeLabel(summary, index);
        if (named) { shape["Label (field=value)"] = `${named.path}=${named.value}`; }
        return shape;
    });
    section("SHAPES", shapes, ["Shape", "Devices", "UntypedDevices", "Observations", "FieldCount",
        ...(context.includeDeviceNames ? ["SampleDeviceNames"] : []), ...(labelled ? ["Label (field=value)"] : [])]);
    section("COMPONENTS", summary.components.map(row => ({ ...row })), ["Source", "Component", "EntityCount", "ObservationCount"]);
    if (summary.messageShapes.length) {
        const typed = summary.messageShapes.some(row => row.MessageType);
        section("MESSAGE TYPES", summary.messageShapes.map(row => ({
            ...row, Component: row.Component || "(main)", Type: row.MessageType ? `${row.Discriminator}=${row.MessageType}` : "",
            Fields: (row.Paths || row.MessageShape).replace(/\|/g, ", ")
        })), ["EventKind", "Component", ...(typed ? ["Type"] : []), "Messages", "Entities", "Fields"]);
    }
    const existing = summary.entityShapes.reduce<JsonObject[]>((rows, row, index) => rows.concat(row.ExistingEntityTypeIds.map(id => ({
        Shape: `${label}${index + 1}`, TypeId: id, DevicesCarryingIt: row.EntityCount - row.UntypedEntityCount,
        Status: usableType(id, context) ? "CONFIRMED by the developer (a usable model exists)" :
            /^urn:example:/i.test(id) ? "placeholder (urn:example namespace, not a usable model)" : "unconfirmed (no model available to the developer)"
    }))), []);
    lines.push("", `${heading} EXISTING TYPES`, "", ...(existing.length ? table(existing, ["Shape", "TypeId", "DevicesCarryingIt", "Status"]) : ["None: all devices are untyped."]), "");
    return lines;
}

/**
 * Append only the statistical contract, never local membership or full device identifiers. Each prompt asks about one part
 * of the fields (all fields when no part is given); part 1 also asks about device types, components and additions.
 */
export function buildDoPrompt(template: string, summary: DataSummary, context: GenerationContext, reference?: ReferenceExample, part?: PromptPart): string {
    const scope = part || { fields: promptFields(summary), index: 0, count: 1 };
    const lines = [template.replace(/\s+$/, "")];
    if (reference) {
        // Reference device names and confirmations never apply: only the developer's own context does.
        const neutral: GenerationContext = { org: context.org, confirmedTypes: [], instructions: "", includeDeviceNames: false };
        lines.push("", "# REFERENCE EXAMPLE (not the developer's data)", "", reference.notes.trim(),
            ...renderSummary(reference.summary, { heading: "### EXAMPLE", label: "R", context: neutral }),
            "", "End of reference example. Everything below is the developer's data.");
    }
    lines.push("", "# DEVELOPER CONTEXT", "",
        `- Confirmed existing types: ${context.confirmedTypes.length ? context.confirmedTypes.join(", ") : "none"}`);
    if (context.instructions.trim()) {
        lines.push(`- Instructions from the developer (follow them unless they conflict with the rules above): ${context.instructions.trim()}`);
    }
    lines.push("", "# DATA SUMMARY", "", ...renderSummary(summary, { heading: "##", label: "S", context, part: scope }));
    lines.push("", "## DEVICE TYPES (fixed: describe each one; do not rename, regroup or add device types)", "",
        ...table(deviceTypeScopes(summary).map(type => ({ Name: type.name, Shapes: type.shapes.join(", "), Devices: type.devices, Components: type.components.join(", ") })),
            ["Name", "Shapes", "Devices", "Components"]), "");
    const described = deviceTypeGroups(summary).filter(group => group.title || group.description);
    if (described.length) {
        lines.push("", "## DEVELOPER DEVICE TYPE TEXT (fixed: these titles and descriptions are used exactly as given; use them as context)", "",
            ...table(described.map(group => ({ Name: group.name, Title: group.title || "", Description: group.description || "" })), ["Name", "Title", "Description"]), "");
    }
    const decided = summary.decisions?.classifications || [];
    if (decided.length) {
        lines.push("", "## DEVELOPER CLASSIFICATIONS (fixed: these fields keep exactly these classes)", "",
            ...table(decided.map(item => ({ Source: item.source, Path: item.path, Class: item.class })), ["Source", "Path", "Class"]), "");
    }
    const facts = summary.decisions?.fieldContext || [];
    if (facts.length) {
        lines.push("", "## DEVELOPER FIELD CONTEXT (fixed: these units and descriptions are used exactly as given)", "",
            ...table(facts.map(item => ({ Source: item.source, Path: item.path, Unit: item.unit || "", Description: item.description || "" })),
                ["Source", "Path", "Unit", "Description"]), "");
    }
    const events = summary.decisions?.events || [];
    if (events.length) {
        lines.push("", "## DEVELOPER EVENTS (these fields are modeled as events, not properties: describe what each event reports when it happens)", "",
            ...table(events.map(item => ({ Source: item.source, Path: item.path })), ["Source", "Path"]), "");
    }
    const ids = scope.fields.map(field => field.id);
    lines.push("", "## THIS PART", "", `Part ${scope.index + 1} of ${scope.count}. Return one "fields" entry for each of the ${ids.length} fields in the FIELDS table` +
        (ids.length ? ` (${ids[0]} to ${ids[ids.length - 1]})` : "") + (scope.index === 0 ? "." :
            ". Device types, components, questions and additions are covered in part 1: return empty arrays for them."), "");
    const result = lines.join("\n");
    assertPrivate(result);
    return result;
}

interface ShapeField { source: string; path: string; observed: string[]; }
function shapeFields(shape: string): ShapeField[] {
    const fields = new Map<string, ShapeField>();
    for (const token of shapeTokens(shape)) {
        const first = token.indexOf(":"); const last = token.lastIndexOf(":");
        if (first < 1 || last <= first) { throw new Error("Summary has an invalid shape field."); }
        const source = token.slice(0, first), path = token.slice(first + 1, last), observed = token.slice(last + 1).split("+");
        const key = fieldKey(source, path);
        const previous = fields.get(key);
        if (previous) { previous.observed.push(...observed); } else { fields.set(key, { source, path, observed }); }
    }
    return [...fields.values()];
}
function fieldRows(summary: DataSummary, field: ShapeField): FieldReportRow[] {
    return summary.fieldReport.filter(row => row.Source === field.source && row.Path === field.path &&
        row.ObservedType.split(/\s*\|\s*/).some(type => field.observed.includes(type)));
}
function jsonType(value: unknown): string {
    return value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "object" ? "object" :
        typeof value === "number" ? Number.isInteger(value) ? "integer" : "number" : typeof value;
}
/** Array item types arrive as Kusto names (long, real, bool, dictionary…); WoT schemas need JSON types. */
function itemType(kusto: string): string {
    const types: { [name: string]: string } = { long: "integer", int: "integer", real: "number", decimal: "number", double: "number",
        bool: "boolean", boolean: "boolean", dictionary: "object", guid: "string", timespan: "string" };
    return types[kusto.toLowerCase()] || kusto;
}
function union(schemas: JsonObject[]): JsonObject {
    const distinct = schemas.filter((schema, index) => schemas.findIndex(other => same(schema, other)) === index);
    return distinct.length === 1 ? distinct[0] : { oneOf: distinct };
}
function primitive(observed: string, integerOnly = false): JsonObject {
    if (observed === "datetime") { return { type: "string", format: "date-time" }; }
    if (observed === "number" && integerOnly) { return { type: "integer" }; }
    if (observed === "array") { return { type: "array", items: {} }; }
    if (observed === "object") { return { type: "object", properties: {} }; }
    return { type: observed };
}
function expectedSchema(summary: DataSummary, field: ShapeField): JsonObject {
    const rows = fieldRows(summary, field);
    // Null is a choice (observed telemetry null by default); a field that only ever sent null stays null.
    const observedTypes = [...new Set(field.observed)];
    const valueTypes = observedTypes.filter(observed => observed !== "null");
    const nullable = !valueTypes.length || allowsNull(summary, field.source, field.path);
    const types = nullable ? observedTypes.includes("null") ? observedTypes : [...observedTypes, "null"] : valueTypes;
    return union(types.map(observed => {
        const matches = rows.filter(row => row.ObservedType.split(/\s*\|\s*/).includes(observed));
        const schema = primitive(observed, matches.length > 0 && matches.every(row => row.IntegerOnly));
        if (observed === "datetime") {
            const samples = matches.reduce<string[]>((all, row) => all.concat(row.SampleValues), []);
            if (samples.length && samples.every(sample => /^\d{4}-\d{2}-\d{2}$/.test(sample.replace(/^"|"$/g, "")))) { schema.format = "date"; }
        }
        if (observed === "array") {
            const dynamics = summary.fieldDynamics?.find(row => row.Source === field.source && row.Path === field.path);
            const types = (dynamics?.ArrayItemTypes || []).map(itemType);
            for (const row of matches) {
                for (const sample of row.SampleValues) {
                    try {
                        const parsed: unknown = JSON.parse(sample);
                        if (Array.isArray(parsed)) { types.push(...parsed.map(jsonType)); }
                    } catch { /* A summary sample can be a display value rather than JSON. */ }
                }
            }
            const distinct = new Set(types);
            if (distinct.has("number")) { distinct.delete("integer"); }
            schema.items = distinct.size ? union([...distinct].sort().map(type => primitive(type === "integer" ? "number" : type, type === "integer"))) : {};
        }
        return schema;
    }));
}
function componentFor(summary: DataSummary, field: ShapeField): string | undefined {
    const head = field.path.split("/")[0];
    return summary.components.some(row => row.Source === field.source && row.Component === head) ? head : undefined;
}
/**
 * A field's property names in its model: its path, without the component prefix. Desired and reported fields with the
 * same path share one property; a twin field named like a telemetry field gets a "Twin" suffix, without overwriting real names.
 */
function propertyParts(summary: DataSummary, field: ShapeField, fields: ShapeField[]): string[] {
    const component = componentFor(summary, field);
    const parts = field.path.split("/").slice(component ? 1 : 0);
    if (field.source === "measurement" || !parts.length) { return parts; }
    const siblings = fields.filter(other => componentFor(summary, other) === component);
    if (siblings.some(other => other.source === "measurement" && other.path === field.path)) {
        const leaf = parts.length - 1;
        let candidate = parts[leaf] + "Twin";
        const originals = new Set(siblings.filter(other => {
            const otherParts = other.path.split("/").slice(component ? 1 : 0);
            return same(parts.slice(0, -1), otherParts.slice(0, -1));
        }).map(other => other.path.split("/").pop()));
        while (originals.has(candidate)) { candidate += "Twin"; }
        parts[leaf] = candidate;
    }
    return parts;
}
/** The same path from the other twin source (desired for reported and back), when the device type has both. */
function twinPartner(field: ShapeField, fields: ShapeField[]): ShapeField | undefined {
    if (field.source !== "reported" && field.source !== "desired") { return undefined; }
    const other = field.source === "reported" ? "desired" : "reported";
    return fields.find(item => item.source === other && item.path === field.path);
}
/** The schema of a property: one field's, or both twin fields' types when desired and reported share the property. */
function propertySchema(summary: DataSummary, field: ShapeField, partner?: ShapeField): JsonObject {
    if (!partner) { return expectedSchema(summary, field); }
    const branches = [expectedSchema(summary, field), expectedSchema(summary, partner)]
        .reduce<JsonObject[]>((all, schema) => all.concat(Array.isArray(schema.oneOf) ? schema.oneOf.map(obj) : [schema]), []);
    return union(branches);
}
/** The developer's unit and description for a property; for a shared twin property, the reported field's first, then the desired one's. */
function propertyContext(summary: DataSummary, field: ShapeField, partner?: ShapeField): { unit?: string; description?: string } | undefined {
    const [first, second] = [field, partner].filter((item): item is ShapeField => !!item)
        .sort((a, b) => a.source === b.source ? 0 : a.source === "reported" ? -1 : 1)
        .map(item => developerContext(summary, item.source, item.path));
    if (!first && !second) { return undefined; }
    const unit = first?.unit ?? second?.unit, description = first?.description ?? second?.description;
    return { ...(unit !== undefined ? { unit } : {}), ...(description !== undefined ? { description } : {}) };
}
/** A component model's ID from a custom main ID: the component name goes before a trailing version (…:pump:2 → …:pump-fan:2). */
export function componentModelId(mainId: string, component: string): string {
    const versioned = /^(.*?)(:\d+)$/.exec(mainId);
    const suffix = "-" + slug(component);
    return versioned ? versioned[1] + suffix + versioned[2] : mainId + suffix;
}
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
/** An event's name: the field's path in its model, joined with "_" (for example alarms_overheat). */
const eventName = (parts: string[]): string => parts.join("_");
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
function classify(summary: DataSummary, field: ShapeField, enrichment?: Enrichment): FieldClass {
    return developerClass(summary, field.source, field.path) || enrichment?.fields.get(fieldKey(field.source, field.path))?.class ||
        ruleClass(summary, field.source, field.path);
}
function visitSchema(schema: JsonObject, pointer: string, visit: (schema: JsonObject, pointer: string) => void): void {
    visit(schema, pointer);
    for (const [name, child] of Object.entries(obj(schema.properties))) {
        if (isObject(child)) { visitSchema(child, pointer + "/properties/" + segment(name), visit); }
    }
    if (isObject(schema.items)) { visitSchema(schema.items, pointer + "/items", visit); }
    if (Array.isArray(schema.items)) { schema.items.forEach((child, index) => { if (isObject(child)) { visitSchema(child, pointer + "/items/" + index, visit); } }); }
    for (const keyword of ["oneOf", "anyOf"]) {
        list(schema[keyword]).forEach((child, index) => { if (isObject(child)) { visitSchema(child, pointer + "/" + keyword + "/" + index, visit); } });
    }
}
function putProperty(model: JsonObject, parts: string[], schema: JsonObject, source: string, writable: boolean): void {
    let properties = obj(model.properties);
    model.properties = properties;
    for (const [depth, part] of parts.slice(0, -1).entries()) {
        let parent = obj(own(properties, part));
        if (!Object.keys(parent).length) {
            // Only a Thing Model's own properties are observable; nested fields are observed through their top-level property.
            parent = { type: "object", title: title(part), description: `Observed ${source === "measurement" ? "telemetry" : "twin"} object; meaning requires developer review.`,
                readOnly: !writable, ...(source !== "desired" && depth === 0 ? { observable: true } : {}), properties: Object.create(null) };
            properties[part] = parent;
        }
        // A read-only object would also lock its writable descendants.
        if (writable) { parent.readOnly = false; }
        properties = obj(parent.properties);
        parent.properties = properties;
    }
    const previous = obj(own(properties, parts[parts.length - 1]));
    if (isObject(previous.properties) && Object.keys(previous.properties).length) { schema.properties = previous.properties; }
    const writableDescendant = (node: JsonObject): boolean => Object.values(obj(node.properties)).some(child =>
        isObject(child) && (child.readOnly === false || writableDescendant(child)));
    if (writableDescendant(schema)) { schema.readOnly = false; }
    properties[parts[parts.length - 1]] = schema;
}

/** Where a summarized field lands in the deterministic draft: a property (file + JSON pointer) or an exclusion. */
export interface FieldTarget {
    source: string; path: string; deviceType: string; file?: string; pointer?: string; property?: JsonObject; excluded?: string;
}

export function draftDoReply(summary: DataSummary, context: GenerationContext, validateModel: ModelValidator, enrichment?: Enrichment): DoReply {
    return draftWithTargets(summary, context, validateModel, enrichment).reply;
}

interface Provenance { confidence: Confidence; evidence: string; alternatives: unknown[]; origin: "copilot" | "developer"; }
const developerFact: Provenance = { confidence: "high", evidence: "Provided by the developer in the device data summary.", alternatives: [], origin: "developer" };

/**
 * Builds every model from the summary. Copilot's enrichment (optional) only adds meaning: titles, descriptions, units,
 * formats, categories, suggestions and instruction-requested additions. Developer facts always win.
 */
export function draftWithTargets(summary: DataSummary, context: GenerationContext, validateModel: ModelValidator, enrichment?: Enrichment):
    { reply: DoReply; targets: FieldTarget[] } {
    const reply: DoReply = { deviceTypes: [], models: [], fieldClassifications: [], interpretations: [], suggestions: [], excluded: [], questions: [] };
    const org = slug(context.org);
    const usedFiles = new Set<string>();
    const uniqueFile = (stem: string): string => {
        const base = slug(stem).slice(0, 140).replace(/-$/, ""); let file = base + ".tm.json"; let index = 2;
        while (usedFiles.has(file) || !safeModelFile(file)) { file = base + "-" + index++ + ".tm.json"; }
        usedFiles.add(file); return file;
    };
    const located: { target: FieldTarget; parts?: string[] }[] = [];
    const groups = deviceTypeGroups(summary);
    for (const group of groups) {
        const shapes = group.shapes.map(index => summary.entityShapes[index]);
        const labels = group.shapes.map(index => `S${index + 1}`);
        const fields = shapes.reduce<ShapeField[]>((all, shape) => {
            for (const field of shapeFields(shape.Shape)) {
                const previous = all.find(other => other.source === field.source && other.path === field.path);
                if (previous) { previous.observed.push(...field.observed); } else { all.push(field); }
            }
            return all;
        }, []);
        const name = group.name;
        const devices = shapes.reduce((sum, shape) => sum + shape.EntityCount, 0);
        const shortNames = context.includeDeviceNames ? shapes.reduce<string[]>((all, shape) => all.concat(shape.SampleTypedEntities, shape.SampleUntypedEntities), [])
            .map(id => id.split(":").pop()).filter(Boolean).sort() : [];
        const label = group.decided ? undefined : shapeLabel(summary, group.shapes[0]);
        const stem = name;
        const mainFile = uniqueFile(stem);
        const carried = shapes[0].ExistingEntityTypeIds.find(id => usableType(id, context) && shapes.every(shape => shape.ExistingEntityTypeIds.includes(id)));
        const typeText = enrichment?.deviceTypes.get(name);
        const description = group.description || typeText?.description || (group.decided
            ? `Device type grouped by the developer from ${labels.length} field layouts; its purpose requires developer confirmation.`
            : label ? `Device type observed from ${plural(devices, "device")}; every device reports ${label.path} "${label.value}". Its purpose requires developer confirmation.`
            : `Device type observed from ${plural(devices, "device")}; its purpose requires developer confirmation.`);
        // Where each recorded value came from: the developer (a fact) or Copilot (a guess with its confidence and reason).
        const origin = new Map<string, Provenance>();
        const remember = (file: string, pointer: string, aspect: string, value: Provenance): void => { origin.set(`${file}\u0000${pointer}\u0000${aspect}`, value); };
        const guessed = (item: { confidence: Confidence; evidence: string; alternatives?: unknown[] }): Provenance =>
            ({ confidence: item.confidence, evidence: item.evidence, alternatives: item.alternatives || [], origin: "copilot" });
        reply.deviceTypes.push({ name, description, shapes: labels, deviceCount: devices, confidence: group.decided ? "high" : typeText?.confidence || "low",
            evidence: group.decided ? `The developer grouped ${labels.length} field layouts, covering ${plural(devices, "device")}.` : typeText?.evidence ||
                `${plural(devices, "device")} sent exactly the same fields${label ? `; each reports ${label.path} "${label.value}"` : ""}.`,
            recommendation: { action: carried ? "assign-existing-type" : "create-new-model", existingTypeId: carried || null, mainModelFile: mainFile,
                reason: carried ? "The developer confirmed a usable type carried by this device type." :
                    `Create a model and reassign all devices in ${labels.length > 1 ? "these shapes" : "this shape"}, including devices carrying placeholder or unconfirmed types.` } });
        const components = [...new Set(fields.map(field => componentFor(summary, field)).filter((value): value is string => Boolean(value)))].sort();
        const targets = new Map<string, ModelDraft>();
        for (const component of ["", ...components]) {
            const file = component ? uniqueFile(stem + "-" + component) : mainFile;
            const described = component ? enrichment?.components.get(component) : typeText;
            const id = group.id ? component ? componentModelId(group.id, component) : group.id : defaultModelId(org, file);
            const model: ModelDraft = { file, deviceType: name, role: component ? "component" : "main", thingModel: {
                "@context": wotContext, "@type": "tm:ThingModel", id,
                title: (!component && group.title) || (group.decided && !component ? undefined : described?.title) ||
                    (component ? title(component) : group.decided ? name : label ? title(label.value) : shortNames.length ? title(shortNames[0]) : name),
                description: component ? described?.description || `Observed component ${component}; its purpose requires developer confirmation.` : description,
                version: { model: "1.0.0" }, properties: Object.create(null)
            } };
            if (described) {
                if (model.thingModel.title === described.title && !(!component && group.title)) { remember(file, "", "title", guessed(described)); }
                if (model.thingModel.description === described.description && !(!component && group.description)) { remember(file, "", "description", guessed(described)); }
            }
            if (!component && group.title) { remember(file, "", "title", developerFact); }
            if (!component && group.description) { remember(file, "", "description", developerFact); }
            targets.set(component, model); reply.models.push(model);
        }
        targets.get("").thingModel.links = components.map(component => ({
            rel: "tm:submodel", href: "./" + targets.get(component).file, instanceName: component
        }));
        // Desired and reported fields with the same path describe one twin property: writable because the cloud can set it.
        const classOf = new Map(fields.map(field => [fieldKey(field.source, field.path), classify(summary, field, enrichment)]));
        const included = (field: ShapeField): boolean => classOf.get(fieldKey(field.source, field.path)) !== "message-metadata";
        const sharedWith = (field: ShapeField): ShapeField | undefined => {
            const partner = twinPartner(field, fields);
            return partner && included(field) && included(partner) ? partner : undefined;
        };
        for (const field of fields) {
            const guess = enrichment?.fields.get(fieldKey(field.source, field.path));
            const classification = classOf.get(fieldKey(field.source, field.path));
            const decided = developerClass(summary, field.source, field.path) !== undefined;
            const classGuess = !decided && guess?.class !== undefined ? guess : undefined;
            reply.fieldClassifications.push({ deviceType: name, source: field.source, path: field.path, class: classification,
                confidence: decided ? "high" : classGuess?.confidence || "low" });
            if (classification === "message-metadata") {
                const reason = decided ? "Left out of the model by the developer." :
                    classGuess ? `Copilot classified this field as message metadata: ${classGuess.evidence}` : "Message envelope metadata; review exclusion.";
                reply.excluded.push({ deviceType: name, source: field.source, path: field.path, class: classification, reason });
                located.push({ target: { source: field.source, path: field.path, deviceType: name, excluded: reason } });
                continue;
            }
            const target = targets.get(componentFor(summary, field) || "");
            const parts = propertyParts(summary, field, fields);
            const partner = sharedWith(field);
            if (partner && field.source === "desired") {
                // The reported field with the same path writes the shared property.
                located.push({ target: { source: field.source, path: field.path, deviceType: name, file: target.file,
                    pointer: "/properties/" + parts.map(segment).join("/properties/") }, parts });
                continue;
            }
            const copilotText = guess || (partner && enrichment?.fields.get(fieldKey(partner.source, partner.path)));
            const event = isEvent(summary, field.source, field.path);
            // An event's title and description sit on the event; its type, unit, format and range on its data.
            const pointer = event ? "/events/" + segment(eventName(parts)) : "/properties/" + parts.map(segment).join("/properties/");
            const dataPointer = event ? pointer + "/data" : pointer;
            const known = propertyContext(summary, field, partner);
            const property: JsonObject = { ...propertySchema(summary, field, partner) };
            const valueType = mainType(property);
            property.title = copilotText?.title || title(field.path.split("/").pop());
            property.description = known?.description || copilotText?.description ||
                `Observed ${field.source === "measurement" ? "telemetry" : "twin"} field classified as ${classification}. Meaning requires developer review.`;
            const unit = known?.unit || (valueType === "number" || valueType === "integer" ? copilotText?.unit : undefined);
            if (unit) { property.unit = unit; }
            if (copilotText?.format && valueType === "string" && property.format === undefined && !property.oneOf) { property.format = copilotText.format; }
            if (copilotText) {
                if (copilotText.title) { remember(target.file, pointer, "title", guessed(copilotText)); }
                if (copilotText.description && !known?.description) { remember(target.file, pointer, "description", guessed(copilotText)); }
                if (copilotText.unit && property.unit === copilotText.unit && !known?.unit) { remember(target.file, dataPointer, "unit", guessed(copilotText)); }
                if (copilotText.format && property.format === copilotText.format) { remember(target.file, dataPointer, "format", guessed(copilotText)); }
            }
            if (known?.unit) { remember(target.file, dataPointer, "unit", developerFact); }
            if (known?.description) { remember(target.file, pointer, "description", developerFact); }
            if (!event) {
                const writable = field.source === "desired" || !!partner;
                property.readOnly = !writable;
                if (field.source !== "desired" && parts.length === 1) { property.observable = true; }
                putProperty(target.thingModel, parts, property, field.source, writable);
                located.push({ target: { source: field.source, path: field.path, deviceType: name, file: target.file, pointer }, parts });
            }
            (reply.fieldSources ||= []).push({ file: target.file, pointer, source: field.source });
            const proposals = enrichment?.suggestions.get(fieldKey(field.source, field.path)) || [];
            for (const item of proposals) {
                const range = item.kind === "range" && item.confidence === "high" && !property.minimum && !property.maximum ?
                    physicalRange(summary, field, valueType, item.proposedValue) : undefined;
                if (range) {
                    property.minimum = range[0];
                    property.maximum = range[1];
                    const limit: Provenance = { confidence: "high", evidence: `A physical or definitional limit: ${item.rationale}`, alternatives: [], origin: "copilot" };
                    remember(target.file, dataPointer, "minimum", limit);
                    remember(target.file, dataPointer, "maximum", limit);
                    continue;
                }
                reply.suggestions.push({ file: target.file, pointer: item.kind === "range" || item.kind === "enum" ? dataPointer : pointer, kind: item.kind,
                    proposedValue: item.proposedValue, confidence: item.confidence, rationale: item.rationale, evidence: "Copilot's reading of the device data summary." });
            }
            if ((classification === "metadata" || classification === "duplicate") && !proposals.some(item => item.kind === "exclude")) {
                reply.suggestions.push({ file: target.file, pointer, kind: "exclude",
                    proposedValue: true, confidence: "low", rationale: "Review whether this field belongs in the device model.", evidence: "Field name and source only." });
            }
            if (event) {
                const { title: eventTitle, description: eventDescription, ...data } = property;
                const events = obj(target.thingModel.events);
                target.thingModel.events = events;
                events[eventName(parts)] = { title: eventTitle, description: eventDescription, data };
                located.push({ target: { source: field.source, path: field.path, deviceType: name, file: target.file, pointer, property: events[eventName(parts)] as JsonObject } });
            }
        }
        // Properties the developer's instructions asked for that are not in the data (for example "add battery status").
        for (const addition of context.instructions.trim() ? enrichment?.additions.filter(item => item.deviceType === name) || [] : []) {
            const target = targets.get(addition.component);
            const properties = obj(target?.thingModel.properties);
            if (!target || Object.prototype.hasOwnProperty.call(properties, addition.name)) { continue; }
            const pointer = "/properties/" + segment(addition.name);
            properties[addition.name] = { type: addition.type, title: addition.title, description: addition.description,
                ...(addition.unit ? { unit: addition.unit } : {}), readOnly: !addition.writable, ...(addition.writable ? {} : { observable: true }) };
            const requested: Provenance = { confidence: "low", evidence: `Added because the developer's instructions asked for it: ${addition.rationale}`, alternatives: [], origin: "copilot" };
            for (const aspect of ["type", "title", "description", "unit", "readOnly", "observable"]) { remember(target.file, pointer, aspect, requested); }
            (reply.fieldSources ||= []).push({ file: target.file, pointer, source: "added" });
            reply.requestedAdditions = [...(reply.requestedAdditions || []),
                { file: target.file, pointer, instruction: context.instructions.trim(), rationale: addition.rationale }];
        }
        for (const target of targets.values()) {
            const record = (pointer: string, aspect: string, value: unknown): void => {
                const known = origin.get(`${target.file}\u0000${pointer}\u0000${aspect}`);
                reply.interpretations.push({ file: target.file, pointer, aspect, value,
                    confidence: known?.confidence || (aspect === "type" || aspect === "format" ? "high" : "low"),
                    evidence: known?.evidence || `Observed structure of ${name} devices; names and source are evidence, not a specification.`,
                    alternatives: known?.alternatives || [], origin: known?.origin || "rules" });
            };
            record("", "deviceType", name);
            record("", "title", target.thingModel.title);
            record("", "description", target.thingModel.description);
            for (const [key, schema] of Object.entries(obj(target.thingModel.properties))) {
                visitSchema(obj(schema), "/properties/" + segment(key), (node, pointer) => {
                    for (const [aspect, value] of Object.entries(node)) {
                        if (!structural.has(aspect)) { record(pointer, aspect, value); }
                    }
                });
            }
            for (const [key, value] of Object.entries(obj(target.thingModel.events))) {
                const pointer = "/events/" + segment(key), event = obj(value);
                for (const aspect of ["@type", "title", "description"]) { if (event[aspect] !== undefined) { record(pointer, aspect, event[aspect]); } }
                visitSchema(obj(event.data), pointer + "/data", (node, at) => {
                    for (const [aspect, item] of Object.entries(node)) {
                        if (!structural.has(aspect)) { record(at, aspect, item); }
                    }
                });
            }
        }
        reply.questions.push(`What is the purpose of ${name}, and what units and meanings should its fields have?`);
    }
    const groupOf = new Map<number, number>();
    groups.forEach((group, position) => group.shapes.forEach(index => groupOf.set(index, position)));
    const related = new Set<string>();
    for (let left = 0; left < summary.entityShapes.length; left++) {
        const a = new Set(shapeFields(summary.entityShapes[left].Shape).map(field => fieldKey(field.source, field.path)));
        for (let right = left + 1; right < summary.entityShapes.length; right++) {
            const pair = `${groupOf.get(left)}|${groupOf.get(right)}`;
            if (groupOf.get(left) !== groupOf.get(right) && !related.has(pair) &&
                shapeFields(summary.entityShapes[right].Shape).some(field => a.has(fieldKey(field.source, field.path)))) {
                related.add(pair);
                reply.questions.push(`Are ${groups[groupOf.get(left)].name} and ${groups[groupOf.get(right)].name} different device types or versions? They remain separate drafts.`);
            }
        }
    }
    if (enrichment) { reply.questions.unshift(...enrichment.questions); }
    const checked = validateDoReply(reply, summary, context, validateModel);
    if (!checked.reply) { throw new Error("Deterministic draft failed validation: " + checked.errors.join("; ")); }
    const files = new Map(reply.models.map(model => [model.file, model.thingModel]));
    return { reply: checked.reply, targets: located.map(({ target, parts }) => parts && target.file ?
        { ...target, property: findProperty(files.get(target.file), parts) } : target) };
}
/** A schema's value type, looking through a "may be null" oneOf (for example number or null is a number). */
function mainType(schema: JsonObject): unknown {
    if (!Array.isArray(schema.oneOf)) { return schema.type; }
    const values = schema.oneOf.filter(branch => obj(branch).type !== "null");
    return values.length === 1 ? obj(values[0]).type : undefined;
}
/**
 * A range Copilot is sure is a physical or definitional limit (for example percent 0 to 100). It must contain every
 * observed value and must not simply be the observed range, which is sample evidence rather than a limit.
 */
function physicalRange(summary: DataSummary, field: ShapeField, valueType: unknown, value: unknown): [number, number] | undefined {
    if (valueType !== "number" && valueType !== "integer") { return undefined; }
    const pair = Array.isArray(value) ? value : isObject(value) ? [value.minimum ?? value.min, value.maximum ?? value.max] : [];
    const [minimum, maximum] = pair;
    if (typeof minimum !== "number" || typeof maximum !== "number" || !Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum >= maximum ||
        valueType === "integer" && (!Number.isInteger(minimum) || !Number.isInteger(maximum))) { return undefined; }
    const rows = fieldRows(summary, field);
    const exact = exactRange(summary, field.source, field.path);
    const lows = [...rows.map(row => row.MinValue), exact?.Min].filter((item): item is number => typeof item === "number");
    const highs = [...rows.map(row => row.MaxValue), exact?.Max].filter((item): item is number => typeof item === "number");
    if (!lows.length || !highs.length) { return undefined; }
    const low = Math.min(...lows), high = Math.max(...highs);
    if (low < minimum || high > maximum || low === minimum && high === maximum) { return undefined; }
    return [minimum, maximum];
}
function findProperty(model: JsonObject, parts: string[]): JsonObject | undefined {
    let node = model;
    for (const part of parts) {
        const value = own(obj(node.properties), part);
        if (!isObject(value)) { return undefined; }
        node = value;
    }
    return node;
}
function schemaTypes(schema: JsonObject): string[] {
    if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
        return list(schema.oneOf || schema.anyOf).reduce<string[]>((types, branch) => types.concat(schemaTypes(obj(branch))), []);
    }
    return typeof schema.type === "string" ? [schema.type] : list(schema.type).filter((type): type is string => typeof type === "string");
}
function schemaMatches(actual: JsonObject, expected: JsonObject): boolean {
    if (!same(schemaTypes(actual).sort(), schemaTypes(expected).sort())) { return false; }
    const expectedBranches = list(expected.oneOf || expected.anyOf);
    if (expectedBranches.length) {
        const actualBranches = list(actual.oneOf || actual.anyOf);
        return expectedBranches.every(branch => actualBranches.some(other => schemaMatches(obj(other), obj(branch))));
    }
    if (expected.format && actual.format !== expected.format) { return false; }
    if (expected.type === "array") {
        if (!isObject(actual.items)) { return false; }
        return !Object.keys(obj(expected.items)).length || schemaMatches(actual.items, obj(expected.items));
    }
    return true;
}

/** Errors are stable check names, never payloads, identifiers, paths, or validator messages. */
export function validateDoReply(value: unknown, summary: DataSummary, context: GenerationContext, validateModel: ModelValidator): { reply?: DoReply; errors: string[] } {
    const errors: string[] = [];
    const fail = (code: string): void => { if (!errors.includes(code)) { errors.push(code); } };
    try {
        if (typeof value === "string") {
            const trimmed = value.trim();
            const fence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed);
            value = JSON.parse(fence ? fence[1] : trimmed);
        }
    } catch { return { errors: ["reply.json.invalid"] }; }
    if (!isObject(value)) { return { errors: ["reply.object.required"] }; }
    try { if (fullEntityId.test(JSON.stringify(value))) { fail("reply.device-identifiers.forbidden"); } }
    catch { return { errors: ["reply.json.invalid"] }; }
    const keys = ["deviceTypes", "models", "fieldClassifications", "interpretations", "suggestions", "excluded", "questions"];
    if (keys.some(key => !Array.isArray(value[key]))) { return { errors: ["reply.arrays.required"] }; }
    const deviceTypes = list(value.deviceTypes).map(obj), models = list(value.models).map(obj);
    const interpretations = list(value.interpretations).map(obj), classifications = list(value.fieldClassifications).map(obj), excluded = list(value.excluded).map(obj);
    const additions = list(value.requestedAdditions).map(obj), usedAdditions = new Set<JsonObject>();
    const instructed = context.instructions.trim().length > 0;
    const shapeIds = summary.entityShapes.map((_shape, index) => `S${index + 1}`);
    const assigned = deviceTypes.reduce<unknown[]>((all, dt) => all.concat(list(dt.shapes)), []);
    if (!same(assigned.slice().sort(), shapeIds.slice().sort())) { fail("shapes.coverage.exact"); }
    const shapeLabels = new Map(summary.entityShapes.map((shape, index) => [shape.Shape, `S${index + 1}`]));
    for (const group of summary.decisions?.deviceTypes || []) {
        const labels = group.shapes.map(shape => shapeLabels.get(shape)).sort();
        const matches = deviceTypes.filter(dt => same(list(dt.shapes).map(String).sort(), labels));
        if (matches.length !== 1 || matches[0].name !== group.name.trim()) { fail("deviceTypes.developer"); }
    }
    if (new Set(deviceTypes.map(dt => dt.name)).size !== deviceTypes.length) { fail("deviceTypes.names.unique"); }
    const names = new Set(deviceTypes.map(dt => dt.name));
    const files = models.map(model => model.file);
    if (files.some(file => !safeModelFile(file))) { fail("models.files.safe"); }
    if (new Set(files.map(file => typeof file === "string" ? file.toLowerCase() : file)).size !== files.length) { fail("models.files.unique"); }
    const ids = models.map(model => obj(model.thingModel).id);
    if (new Set(ids).size !== ids.length) { fail("models.ids.unique"); }
    const byFile = new Map(models.filter(model => typeof model.file === "string").map(model => [model.file as string, model]));
    for (const dt of deviceTypes) {
        if (!text(dt.name) || !text(dt.description) || !text(dt.evidence) || !confidence(dt.confidence) ||
            !Array.isArray(dt.shapes) || !dt.shapes.length || dt.shapes.some(id => typeof id !== "string") ||
            typeof dt.deviceCount !== "number") { fail("deviceTypes.contract"); }
        const selected = list(dt.shapes).map(id => summary.entityShapes[shapeIds.indexOf(String(id))]).filter(Boolean);
        if (dt.deviceCount !== selected.reduce((count, shape) => count + shape.EntityCount, 0)) { fail("deviceTypes.deviceCount"); }
        const confirmed = selected.length ? selected[0].ExistingEntityTypeIds.filter(id => usableType(id, context) &&
            selected.every(shape => shape.ExistingEntityTypeIds.includes(id))) : [];
        const rec = obj(dt.recommendation);
        if (!text(rec.reason) || !safeModelFile(rec.mainModelFile)) { fail("recommendation.contract"); }
        if (rec.action === "assign-existing-type") {
            if (typeof rec.existingTypeId !== "string" || !confirmed.includes(rec.existingTypeId)) { fail("recommendation.type.not-confirmed"); }
        } else if (rec.action !== "create-new-model" || rec.existingTypeId !== null) { fail("recommendation.action"); }
        const ownedModels = models.filter(model => model.deviceType === dt.name);
        const mains = ownedModels.filter(model => model.role === "main");
        if (mains.length !== 1 || mains[0]?.file !== rec.mainModelFile) { fail("models.main.exact"); }
        const main = obj(mains[0]?.thingModel);
        const fields = selected.reduce<ShapeField[]>((all, shape) => {
            for (const field of shapeFields(shape.Shape)) {
                const previous = all.find(other => other.source === field.source && other.path === field.path);
                if (previous) { previous.observed.push(...field.observed); } else { all.push(field); }
            }
            return all;
        }, []);
        const components = [...new Set(fields.map(field => componentFor(summary, field)).filter(Boolean))];
        const links = list(main.links).map(obj);
        const targets = new Map<string, JsonObject>();
        for (const component of components) {
            const matching = links.filter(link => link.rel === "tm:submodel" && link.instanceName === component &&
                typeof link.href === "string" && link.href.startsWith("./") && safeModelFile(link.href.slice(2)));
            const target = matching.length === 1 ? byFile.get(String(matching[0].href).slice(2)) : undefined;
            if (!target || target.role !== "component" || target.deviceType !== dt.name) { fail("components.links.exact"); }
            else { targets.set(component, obj(target.thingModel)); }
        }
        if (links.length !== components.length || ownedModels.filter(model => model.role === "component").length !== components.length ||
            new Set(links.map(link => link.href)).size !== links.length) { fail("components.models.exact"); }
        for (const field of fields) {
            const classified = classifications.filter(item => item.deviceType === dt.name && item.source === field.source && item.path === field.path);
            if (classified.length !== 1) { fail("fields.classification.exact"); }
            const omissions = excluded.filter(item => item.deviceType === dt.name && item.source === field.source && item.path === field.path);
            const parts = propertyParts(summary, field, fields);
            const twin = twinPartner(field, fields);
            const partner = twin && !omissions.length && !excluded.some(item => item.deviceType === dt.name && item.source === twin.source && item.path === twin.path) ? twin : undefined;
            const known = propertyContext(summary, field, partner);
            if (isEvent(summary, field.source, field.path)) {
                const owner = targets.get(componentFor(summary, field)) || (componentFor(summary, field) ? {} : main);
                const event = own(obj(owner.events), eventName(parts));
                if (!isObject(event) && omissions.length !== 1) { fail("fields.coverage"); }
                if (!isObject(event)) { continue; }
                if (omissions.length) { fail("fields.modeled-and-excluded"); }
                if (!isObject(event.data) || !schemaMatches(event.data, expectedSchema(summary, field))) { fail("fields.types"); }
                if (known && (known.unit !== undefined && obj(event.data).unit !== known.unit ||
                    known.description !== undefined && event.description !== known.description)) { fail("fields.developer-context"); }
                continue;
            }
            const property = findProperty(targets.get(componentFor(summary, field)) || (componentFor(summary, field) ? {} : main), parts);
            if (!property && omissions.length !== 1) { fail("fields.coverage"); }
            if (property && omissions.length) { fail("fields.modeled-and-excluded"); }
            if (property && !schemaMatches(property, propertySchema(summary, field, partner))) { fail("fields.types"); }
            if (property && known && (known.unit !== undefined && property.unit !== known.unit ||
                known.description !== undefined && property.description !== known.description)) { fail("fields.developer-context"); }
            const writable = field.source === "desired" || !!partner;
            const containsDesired = fields.some(other => other.source === "desired" &&
                componentFor(summary, other) === componentFor(summary, field) &&
                propertyParts(summary, other, fields).length > parts.length &&
                same(propertyParts(summary, other, fields).slice(0, parts.length), parts));
            const deviceSent = field.source !== "desired" || !!partner;
            if (property && (property.readOnly !== (!writable && !containsDesired) ||
                (parts.length === 1 ? deviceSent && property.observable !== true : property.observable !== undefined))) { fail("fields.flags"); }
            if (property && writable) {
                const target = targets.get(componentFor(summary, field)) || main;
                for (let depth = 1; depth < parts.length; depth++) {
                    if (findProperty(target, parts.slice(0, depth))?.readOnly === true) { fail("fields.writable-ancestors"); }
                }
            }
        }
        // Every model property and event must trace back to a summary field, so content copied from the reference example (or invented) fails.
        const traced = new Map<JsonObject, { paths: Set<string>; open: Set<string>; events: Set<string> }>();
        for (const field of fields) {
            const component = componentFor(summary, field);
            const target = component ? targets.get(component) : main;
            if (!target) { continue; }
            const entry = traced.get(target) || { paths: new Set<string>(), open: new Set<string>(), events: new Set<string>() };
            traced.set(target, entry);
            const parts = propertyParts(summary, field, fields);
            if (isEvent(summary, field.source, field.path)) { entry.events.add(eventName(parts)); continue; }
            for (let depth = 1; depth <= parts.length; depth++) { entry.paths.add(JSON.stringify(parts.slice(0, depth))); }
            if (field.observed.includes("object")) { entry.open.add(JSON.stringify(parts)); }
        }
        for (const model of ownedModels) {
            const tm = obj(model.thingModel);
            const entry = traced.get(tm) || { paths: new Set<string>(), open: new Set<string>(), events: new Set<string>() };
            if (Object.keys(obj(tm.events)).some(key => !entry.events.has(key))) { fail("fields.invented"); }
            const walk = (node: JsonObject, prefix: string[], pointer: string): void => {
                for (const key of Object.keys(obj(node.properties))) {
                    const id = JSON.stringify([...prefix, key]), childPointer = `${pointer}/properties/${segment(key)}`;
                    if (!entry.paths.has(id)) {
                        const addition = additions.find(item => item.file === model.file && item.pointer === childPointer);
                        if (addition && instructed) { usedAdditions.add(addition); } else { fail("fields.invented"); }
                        continue;
                    }
                    if (!entry.open.has(id)) { walk(obj(own(obj(node.properties), key)), [...prefix, key], childPointer); }
                }
            };
            walk(tm, [], "");
        }
        const validField = (item: JsonObject): boolean => fields.some(field => item.source === field.source && item.path === field.path);
        if (classifications.filter(item => item.deviceType === dt.name).some(item => !validField(item)) ||
            excluded.filter(item => item.deviceType === dt.name).some(item => !validField(item))) { fail("fields.references"); }
    }
    const developerTypes = new Map(deviceTypeGroups(summary).map(group => [group.name, group]));
    for (const model of models) {
        const tm = obj(model.thingModel);
        if (!names.has(model.deviceType) || !["main", "component"].includes(model.role as string) || !isObject(model.thingModel)) { fail("models.contract"); }
        const contextValues = Array.isArray(tm["@context"]) ? tm["@context"] : [tm["@context"]];
        const typeValues = Array.isArray(tm["@type"]) ? tm["@type"] : [tm["@type"]];
        const group = developerTypes.get(String(model.deviceType));
        const main = model.role === "main";
        const idOk = typeof tm.id === "string" && (group?.id ? main ? tm.id === group.id : isAbsoluteModelId(tm.id) :
            new RegExp(`^urn:${slug(context.org)}:do:model:[a-z0-9]+(?:-[a-z0-9]+)*:1$`).test(tm.id));
        if (!contextValues.includes(wotContext) || !typeValues.includes("tm:ThingModel") || !text(tm.title) || !text(tm.description) ||
            obj(tm.version).model !== "1.0.0" || !idOk) { fail("models.basics"); }
        if (main && (group?.title && tm.title !== group.title || group?.description && tm.description !== group.description)) { fail("models.developer-text"); }
        if (Object.keys(tm).some(key => key !== "events" && forbiddenModel.has(key) || forbidden.has(key))) { fail("models.forbidden"); }
        try { if (validateModel(tm).length) { fail("models.official-schema"); } } catch { fail("models.official-schema"); }
        const recorded = (pointer: string, aspect: string, actual: unknown): void => {
            const rows = interpretations.filter(item => item.file === model.file && item.pointer === pointer && item.aspect === aspect);
            if (rows.length !== 1 || !same(rows[0]?.value, actual)) { fail("interpretations.enrichment.unrecorded"); }
        };
        recorded("", "deviceType", model.deviceType); recorded("", "title", tm.title); recorded("", "description", tm.description);
        for (const [aspect, actual] of Object.entries(tm)) {
            if (!["@context", "@type", "id", "version", "properties", "links", "title", "description"].includes(aspect) &&
                !forbiddenModel.has(aspect) && !forbidden.has(aspect)) { recorded("", aspect, actual); }
        }
        if (typeValues.some(type => type !== "tm:ThingModel")) { recorded("", "type", tm["@type"]); }
        const approvedLimit = (pointer: string, node: JsonObject): boolean => (mainType(node) === "number" || mainType(node) === "integer") &&
            typeof node.minimum === "number" && typeof node.maximum === "number" && node.minimum < node.maximum &&
            ["minimum", "maximum"].every(aspect => interpretations.some(item => item.file === model.file && item.pointer === pointer && item.aspect === aspect &&
                same(item.value, node[aspect]) && item.origin === "copilot" && item.confidence === "high"));
        for (const [key, schema] of Object.entries(obj(tm.properties))) {
            if (!isObject(schema)) { fail("models.schema.contract"); continue; }
            visitSchema(schema, "/properties/" + segment(key), (node, pointer) => {
                if (Object.keys(node).some(key => (forbidden.has(key) || forbiddenModel.has(key)) && !(limits.has(key) && approvedLimit(pointer, node)))) {
                    fail("models.constraints.forbidden");
                }
                if (pointer.includes("/properties/") && !pointer.includes("/items") && !pointer.includes("/oneOf/") && !pointer.includes("/anyOf/") &&
                    (!text(node.title) || !text(node.description))) { fail("models.properties.enriched"); }
                for (const [aspect, actual] of Object.entries(node)) {
                    if (!structural.has(aspect) && (!forbidden.has(aspect) || limits.has(aspect)) && !forbiddenModel.has(aspect)) { recorded(pointer, aspect, actual); }
                }
            });
        }
        for (const [key, value] of Object.entries(obj(tm.events))) {
            const pointer = "/events/" + segment(key);
            if (!isObject(value) || !isObject(value.data) || Object.keys(value).some(aspect => !["@type", "title", "description", "data"].includes(aspect))) {
                fail("models.events.contract"); continue;
            }
            if (!text(value.title) || !text(value.description)) { fail("models.properties.enriched"); }
            for (const aspect of ["@type", "title", "description"]) { if (value[aspect] !== undefined) { recorded(pointer, aspect, value[aspect]); } }
            visitSchema(value.data, pointer + "/data", (node, at) => {
                if (Object.keys(node).some(aspect => (forbidden.has(aspect) || forbiddenModel.has(aspect)) && !(limits.has(aspect) && approvedLimit(at, node)))) {
                    fail("models.constraints.forbidden");
                }
                for (const [aspect, actual] of Object.entries(node)) {
                    if (!structural.has(aspect) && (!forbidden.has(aspect) || limits.has(aspect)) && !forbiddenModel.has(aspect)) { recorded(at, aspect, actual); }
                }
            });
        }
    }
    for (const item of interpretations) {
        if (!safeModelFile(item.file) || !byFile.has(item.file) || typeof item.pointer !== "string" || !text(item.aspect) || !confidence(item.confidence) ||
            !text(item.evidence) || !Array.isArray(item.alternatives) || !Object.prototype.hasOwnProperty.call(item, "value")) { fail("interpretations.contract"); }
    }
    for (const item of classifications) {
        if (!names.has(item.deviceType) || !text(item.source) || !text(item.path) || !classes.includes(item.class as FieldClass) ||
            !confidence(item.confidence)) { fail("classifications.contract"); }
        const fixed = developerClass(summary, String(item.source), String(item.path));
        if (fixed !== undefined && item.class !== fixed) { fail("classifications.developer"); }
    }
    for (const item of excluded) {
        if (!names.has(item.deviceType) || !text(item.source) || !text(item.path) || !classes.includes(item.class as FieldClass) || !text(item.reason)) { fail("excluded.contract"); }
    }
    for (const itemValue of list(value.suggestions)) {
        const item = obj(itemValue);
        const kinds = ["range", "enum", "event", "rename", "exclude", "include", "duplicate", "other"];
        if (!safeModelFile(item.file) || !byFile.has(item.file) || typeof item.pointer !== "string" || !kinds.includes(item.kind as string) ||
            !confidence(item.confidence) || !text(item.rationale) || !text(item.evidence) || !Object.prototype.hasOwnProperty.call(item, "proposedValue")) { fail("suggestions.contract"); }
    }
    if (list(value.questions).some(question => !text(question))) { fail("questions.contract"); }
    if (value.requestedAdditions !== undefined && !Array.isArray(value.requestedAdditions)) { fail("additions.contract"); }
    if (additions.length && !instructed) { fail("additions.without-instructions"); }
    for (const item of additions) {
        if (!safeModelFile(item.file) || typeof item.pointer !== "string" || !text(item.instruction) || !text(item.rationale) ||
            (instructed && !usedAdditions.has(item))) { fail("additions.contract"); }
    }
    return errors.length ? { errors } : { reply: value as unknown as DoReply, errors };
}

/** The prompt template and the bundled reference example; each part's prompt is built from them. */
export interface PromptSource { template: string; reference?: ReferenceExample; }
/** A request failure whose message is safe to show: it never contains reply, prompt or summary content. */
export class RequestFailure extends Error { }
export const copilotUnavailable = "Copilot is not available.";
export interface GenerationResult {
    reply: DoReply; source: "copilot" | "deterministic"; failures: string[]; attempts: number;
    /** Fields Copilot described, out of all fields in the summary. */
    described: number; fields: number;
}

/**
 * Asks Copilot to describe the fields part by part (each answer stays short), then builds the models with those
 * descriptions. Parts that fail keep rule-based text; if nothing usable arrives, the result is the deterministic draft.
 */
export async function generateDoReply(summary: DataSummary, context: GenerationContext, validateModel: ModelValidator, prompt: PromptSource,
    request?: (prompt: string, token: Cancellation) => Promise<string>, token: Cancellation = { isCancellationRequested: false },
    progress: (message: string) => void = () => undefined): Promise<GenerationResult> {
    checkCancellation(token);
    const fields = promptFields(summary);
    const parts = promptParts(fields);
    // Built (and checked for device identifiers) before anything is sent.
    const prompts = parts.map((part, index) => buildDoPrompt(prompt.template, summary, context, prompt.reference, { fields: part, index, count: parts.length }));
    const scope = {
        deviceTypes: deviceTypeScopes(summary).map(type => ({ name: type.name, components: type.components })),
        fixedClasses: new Set((summary.decisions?.classifications || []).map(item => fieldKey(item.source, item.path))),
        instructed: context.instructions.trim().length > 0,
    };
    const failures: string[] = [];
    const enrichment = emptyEnrichment();
    let attempts = 0, answered = 0;
    if (!request) { failures.push(copilotUnavailable); }
    else {
        parts: for (let index = 0; index < parts.length; index++) {
            const label = parts.length > 1 ? `Part ${index + 1} of ${parts.length}: ` : "";
            let nextPrompt = prompts[index];
            let usable = false;
            for (let attempt = 0; attempt < 3 && !usable; attempt++) {
                checkCancellation(token);
                progress(attempt ? `${label}Copilot is fixing its answer (attempt ${attempt + 1} of 3)` : `${label}Copilot is describing ${parts[index].length} fields`);
                attempts++;
                let response: string;
                try { response = await request(nextPrompt, token); }
                catch (error) {
                    checkCancellation(token);
                    if (error instanceof GenerationCancelled || ["Canceled", "CancellationError", "AbortError"].includes(String(obj(error).name))) { throw new GenerationCancelled(); }
                    failures.push(error instanceof RequestFailure ? error.message : "Copilot could not complete the request.");
                    // Limits, permissions and timeouts affect every part, so stop asking.
                    break parts;
                }
                checkCancellation(token);
                const checked = checkEnrichment(response, { ...scope, fields: parts[index], first: index === 0 });
                if (checked.enrichment) { mergeEnrichment(enrichment, checked.enrichment); answered++; usable = true; continue; }
                if (attempt === 2) {
                    failures.push(`Copilot's answer${parts.length > 1 ? ` for part ${index + 1}` : ""} could not be used (${checked.errors.join(", ")}).`);
                }
                nextPrompt = prompts[index] + "\n\n# REPAIR\nReturn a complete replacement JSON object for this part. Failed checks:\n" +
                    checked.errors.map(error => "- " + error).join("\n") + "\nDo not reproduce the previous response.";
                assertPrivate(nextPrompt);
            }
            // A model that cannot answer the first part will not answer the others.
            if (!answered) { break; }
        }
    }
    checkCancellation(token);
    if (answered) {
        try {
            const reply = draftDoReply(summary, context, validateModel, enrichment);
            const described = enrichment.fields.size;
            if (described < fields.length) {
                failures.unshift(`Copilot described ${described} of ${fields.length} fields; the others keep rule-based titles and descriptions.`);
            }
            return { reply, source: "copilot", failures, attempts, described, fields: fields.length };
        } catch { failures.push("Copilot's descriptions did not produce valid models."); }
    }
    const reply = draftDoReply(summary, context, validateModel);
    checkCancellation(token);
    return { reply, source: "deterministic", failures: [...new Set(failures)], attempts, described: 0, fields: fields.length };
}

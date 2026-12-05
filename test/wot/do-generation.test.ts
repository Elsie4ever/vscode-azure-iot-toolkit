// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import {
    buildDoPrompt, copilotUnavailable, DoReply, draftDoReply, generateDoReply, GenerationContext, PromptSource, ReferenceExample, RequestFailure, safeModelFile,
    validateDoReply,
} from "../../src/wot/core/ai/doGeneration";
import { checkEnrichment, plainStatement, promptFields, promptParts } from "../../src/wot/core/ai/enrichment";
import { JsonObject } from "../../src/wot/core/detect";
import { GenerationCancelled } from "../../src/wot/core/output";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { DataSummary } from "../../src/wot/core/summary/model";
import { createModelValidator } from "../../src/wot/core/validate";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const validateModel = createModelValidator(JSON.parse(read("resources\\wot\\tm-json-schema-validation.json")));
const template = read("resources\\wot\\prompts\\generate.prompt.md");
const referenceCodec = createDataSummaryCodec(JSON.parse(read("resources\\wot\\data-summary.schema.json")));
const reference: ReferenceExample = {
    notes: read("resources\\wot\\prompts\\reference\\fabric-example.notes.md"),
    summary: referenceCodec.parse(read("resources\\wot\\prompts\\reference\\fabric-example.data-summary.json")),
};
const context: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };
const fabric: DataSummary = JSON.parse(read("test\\wot\\fixtures\\do-fabric-generation.data-summary.json"));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const object = (value: unknown): JsonObject => value as JsonObject;
const properties = (reply: DoReply, model = 0): JsonObject => object(reply.models[model].thingModel.properties);
const property = (reply: DoReply, name: string, model = 0): JsonObject => object(properties(reply, model)[name]);
const schemaTypes = (schema: JsonObject): unknown[] => (Array.isArray(schema.oneOf) ? schema.oneOf.map(branch => object(branch).type) : [schema.type]).sort();
type Field = [string, string, string, boolean?];
function synthetic(groups: Field[][], components: string[] = []): DataSummary {
    const fields = groups.reduce<Field[]>((all, group) => all.concat(group), []).filter((field, index, all) =>
        all.findIndex(other => other[0] === field[0] && other[1] === field[1] && other[2] === field[2]) === index);
    return {
        overview: [{ EventKind: "measurement", Observations: 2, Entities: groups.length, TypedEntities: 0, UntypedEntities: groups.length, EntityTypeIds: [] }],
        fieldReport: fields.map(([Source, Path, ObservedType, IntegerOnly]) => ({
            Source, Path, ObservedType, IntegerOnly: !!IntegerOnly, EntityCount: 1, EntityCoveragePct: 100, ObservationCount: 2,
            ObservationCoveragePct: 100, DistinctValues: 2, MinValue: null, MaxValue: null, SampleValues: []
        })),
        entityShapes: groups.map(group => ({
            Shape: group.map(([source, path, type]) => `${source}:${path}:${type}`).join("|"), EntityCount: 1, UntypedEntityCount: 1,
            ObservationCount: 2, ExistingEntityTypeIds: [], SampleTypedEntities: [], SampleUntypedEntities: ["urn:azureiot:adr:customer:device-secret"],
            FieldCount: group.length
        })),
        components: components.reduce<DataSummary["components"]>((all, Component) =>
            all.concat(["measurement", "reported", "desired"].map(Source => ({ Source, Component, EntityCount: 1, ObservationCount: 2 }))), []),
        messageShapes: []
    };
}
const basic = synthetic([[["measurement", "temperature", "number"], ["reported", "count", "number", true], ["desired", "setpoint", "number"]]]);
function expectError(reply: DoReply, summary: DataSummary, code: string, ctx = context): void {
    const result = validateDoReply(reply, summary, ctx, validateModel);
    assert.ok(!result.reply);
    assert.ok(result.errors.includes(code), result.errors.join(", "));
}
function updateInterpretation(reply: DoReply, pointer: string, aspect: string, value: unknown): void {
    const row = reply.interpretations.find(item => item.pointer === pointer && item.aspect === aspect);
    assert.ok(row);
    row.value = value;
}

suite("DO generic generation contract", () => {
    test("bundled reference is a schema-valid sanitized summary without device identifiers", () => {
        const raw = read("resources\\wot\\prompts\\reference\\fabric-example.data-summary.json");
        assert.ok(!/urn:azureiot:/i.test(raw));
        assert.ok(reference.summary.entityShapes.every(shape => !shape.SampleTypedEntities.length && !shape.SampleUntypedEntities.length));
        assert.ok(reference.summary.fieldReport.some(row => row.Path === "thermostat/fanSpeed"));
        assert.ok(!reference.summary.local);
    });
    test("reference example precedes the developer's evidence with distinct labels", () => {
        const prompt = buildDoPrompt(template, basic, { ...context, includeDeviceNames: true, confirmedTypes: ["urn:example:ThermoProX200"] }, reference);
        assert.ok(prompt.startsWith(template.trim()));
        const start = prompt.indexOf("# REFERENCE EXAMPLE (not the developer's data)");
        const developer = prompt.indexOf("# DEVELOPER CONTEXT");
        assert.ok(start > 0 && start < developer);
        const example = prompt.slice(start, developer), evidence = prompt.slice(prompt.indexOf("# DATA SUMMARY"));
        assert.ok(example.includes(reference.notes.trim()));
        for (const name of ["OVERVIEW", "FIELDS", "SHAPES", "COMPONENTS", "MESSAGE TYPES", "EXISTING TYPES"]) {
            assert.ok(example.includes("### EXAMPLE " + name), name);
        }
        assert.ok(example.includes("| R1 |"));
        assert.ok(!/\| S\d+ \|/.test(example));
        assert.ok(example.includes("placeholder (urn:example"));
        assert.ok(!example.includes("SampleDeviceNames"));
        assert.ok(!evidence.includes("fanSpeed") && !evidence.includes("ThermoProX200") && !evidence.includes("| R1 |"));
        assert.ok(evidence.includes("| S1 |") && evidence.includes("temperature"));
    });
    test("full device identifiers are refused in the reference example too", () => {
        assert.throws(() => buildDoPrompt(template, basic, context, { ...reference, notes: reference.notes + " urn:azureiot:adr:private:secret" }),
            /full device identifiers/);
    });
    test("properties copied from the reference or invented fail validation", () => {
        const reply = draftDoReply(basic, context, validateModel);
        assert.deepStrictEqual(validateDoReply(reply, basic, context, validateModel).errors, []);
        const copied = clone(reply);
        properties(copied).fanSpeed = { type: "integer", title: "Fan speed", description: "Likely fan speed.", readOnly: true, observable: true };
        for (const [aspect, value] of [["type", "integer"], ["title", "Fan speed"], ["description", "Likely fan speed."], ["readOnly", true], ["observable", true]]) {
            copied.interpretations.push({ file: copied.models[0].file, pointer: "/properties/fanSpeed", aspect: String(aspect), value,
                confidence: "low", evidence: "copied", alternatives: [] });
        }
        expectError(copied, basic, "fields.invented");
        const nested = clone(reply);
        object(property(nested, "temperature")).properties = { extra: { type: "number", title: "Extra", description: "Invented." } };
        expectError(nested, basic, "fields.invented");
    });
    test("instructions appear in the prompt only when given", () => {
        assert.ok(!buildDoPrompt(template, basic, context).includes("Instructions from the developer"));
        const prompt = buildDoPrompt(template, basic, { ...context, instructions: "  add more properties for battery status  " });
        assert.ok(prompt.includes("- Instructions from the developer (follow them unless they conflict with the rules above): add more properties for battery status\n"));
    });
    function withAddition(reply: DoReply, pointer = "/properties/batteryStatus"): DoReply {
        const added = clone(reply), file = added.models[0].file;
        const schema = { type: "string", title: "Battery status", description: "Requested by the developer.", readOnly: true, observable: true };
        properties(added).batteryStatus = schema;
        for (const [aspect, value] of Object.entries(schema)) {
            added.interpretations.push({ file, pointer: "/properties/batteryStatus", aspect, value, confidence: "low", evidence: "developer instruction", alternatives: [] });
        }
        added.requestedAdditions = [{ file, pointer, instruction: "add more properties for battery status", rationale: "Requested by the developer." }];
        return added;
    }
    test("instruction-requested additions are accepted when declared", () => {
        const instructed = { ...context, instructions: "add more properties for battery status" };
        const reply = withAddition(draftDoReply(basic, instructed, validateModel));
        assert.deepStrictEqual(validateDoReply(reply, basic, instructed, validateModel).errors, []);
    });
    test("additions require instructions, a declaration and a matching untraced property", () => {
        const instructed = { ...context, instructions: "add more properties for battery status" };
        const reply = withAddition(draftDoReply(basic, instructed, validateModel));
        expectError(reply, basic, "additions.without-instructions");
        expectError(reply, basic, "fields.invented");
        const undeclared = clone(reply); delete undeclared.requestedAdditions;
        expectError(undeclared, basic, "fields.invented", instructed);
        expectError(withAddition(draftDoReply(basic, instructed, validateModel), "/properties/temperature"), basic, "additions.contract", instructed);
        const missingReason = clone(reply); missingReason.requestedAdditions[0].instruction = "";
        expectError(missingReason, basic, "additions.contract", instructed);
        const constrained = clone(reply); object(property(constrained, "batteryStatus")).enum = ["ok", "low"];
        expectError(constrained, basic, "models.constraints.forbidden", instructed);
    });
    test("Fabric reference reply keeps passing the invented-property check", () => {
        const reply: DoReply = JSON.parse(read("test\\wot\\fixtures\\do-fabric-generation.v2reply.json"));
        assert.ok(!validateDoReply(reply, fabric, context, validateModel).errors.includes("fields.invented"));
        const other = synthetic([[["measurement", "pressure", "number"]]]);
        assert.ok(validateDoReply(reply, other, context, validateModel).errors.length > 0);
    });
    test("constructed v2 reply from real Fabric summary passes generic and official checks (not a live Copilot run)", () => {
        const reply: DoReply = JSON.parse(read("test\\wot\\fixtures\\do-fabric-generation.v2reply.json"));
        assert.deepStrictEqual(validateDoReply(JSON.stringify(reply), fabric, context, validateModel).errors, []);
        assert.strictEqual(reply.deviceTypes.length, 1);
        assert.strictEqual(reply.models.length, 3);
        assert.ok(reply.interpretations.length > 100);
    });
    test("exact template is preserved; five tables, context, dynamics and anonymous S labels are appended", () => {
        const summary = clone(basic);
        summary.fieldDynamics = [{
            Source: "measurement", Path: "temperature", Transitions: 1, ChangeRatePct: 100, IncreasingPct: 100, DecreasingPct: 0,
            MedianIntervalSec: 10, TrueRatioPct: null, AvgDistinctPerDevice: 2, MaxDistinctPerDevice: 2, ConstantPerDevice: false,
            ConstantEverywhere: false, MinLength: null, MaxLength: null, ArrayItemTypes: null
        }];
        summary.messageShapes = [{ EventKind: "measurement", Component: "", MessageShape: "temperature", Messages: 2, Entities: 1 }];
        const prompt = buildDoPrompt(template, summary, { ...context, instructions: "Use conservative units." });
        assert.ok(prompt.startsWith(template.trim()));
        for (const name of ["OVERVIEW", "FIELDS", "FIELD DYNAMICS", "SHAPES", "COMPONENTS", "MESSAGE TYPES", "EXISTING TYPES"]) {
            assert.ok(prompt.includes("## " + name));
        }
        assert.ok(prompt.includes("Use conservative units."));
        assert.ok(prompt.includes("S1"));
        assert.ok(!prompt.includes("device-secret"));
        assert.ok(!prompt.includes("urn:azureiot:adr:"));
    });
    test("device names are opt in and local metadata is never sent", () => {
        const summary = clone(basic);
        summary.local = { version: 1, origin: "samples", membershipComplete: true, files: [], warnings: ["secret-local-warning"],
            entities: [], fields: [], relatedShapes: [], componentMode: "nested" };
        const prompt = buildDoPrompt(template, summary, { ...context, includeDeviceNames: true });
        assert.ok(prompt.includes("device-secret"));
        assert.ok(!prompt.includes("secret-local-warning"));
        assert.ok(!prompt.includes("urn:azureiot:adr:"));
    });
    for (const location of ["template", "instructions", "confirmedTypes", "sample", "path", "existingType"] as const) {
        test(`prompt refuses full device identifier in ${location}`, () => {
            const id = "urn:azureiot:adr:private:secret";
            const summary = clone(basic), ctx = clone(context);
            let source = template;
            if (location === "template") { source += id; }
            if (location === "instructions") { ctx.instructions = "An embedded " + id + " sample"; }
            if (location === "confirmedTypes") { ctx.confirmedTypes = [id]; }
            if (location === "sample") { summary.fieldReport[0].SampleValues = [id]; }
            if (location === "path") { summary.fieldReport[0].Path = id; }
            if (location === "existingType") { summary.entityShapes[0].ExistingEntityTypeIds = [id]; }
            assert.throws(() => buildDoPrompt(source, summary, ctx), error => !String(error).includes("private:secret"));
        });
    }
    test("existing status distinguishes confirmed usable, placeholder and unconfirmed IDs", () => {
        const summary = clone(basic);
        summary.entityShapes[0].ExistingEntityTypeIds = ["urn:contoso:model:usable", "urn:example:placeholder", "urn:contoso:model:unknown"];
        const prompt = buildDoPrompt(template, summary, { ...context, confirmedTypes: ["urn:contoso:model:usable", "urn:example:placeholder"] });
        assert.ok(prompt.includes("CONFIRMED by the developer"));
        assert.ok(prompt.includes("placeholder (urn:example"));
        assert.ok(prompt.includes("unconfirmed (no model"));
    });
    test("placeholder and unconfirmed typed devices are all included in new-model recommendations", () => {
        for (const id of ["urn:example:placeholder", "urn:contoso:model:unknown"]) {
            const summary = clone(basic);
            summary.entityShapes[0].ExistingEntityTypeIds = [id];
            summary.entityShapes[0].UntypedEntityCount = 0;
            const reply = draftDoReply(summary, context, validateModel);
            assert.strictEqual(reply.deviceTypes[0].deviceCount, 1);
            assert.strictEqual(reply.deviceTypes[0].recommendation.action, "create-new-model");
            reply.deviceTypes[0].recommendation.action = "assign-existing-type";
            reply.deviceTypes[0].recommendation.existingTypeId = id;
            expectError(reply, summary, "recommendation.type.not-confirmed");
        }
    });
    test("even developer confirmed example placeholder IDs cannot be assigned", () => {
        const summary = clone(basic), ctx = { ...context, confirmedTypes: ["urn:example:placeholder"] };
        summary.entityShapes[0].ExistingEntityTypeIds = ctx.confirmedTypes;
        const reply = draftDoReply(summary, ctx, validateModel);
        assert.strictEqual(reply.deviceTypes[0].recommendation.action, "create-new-model");
    });
    test("confirmed usable carried type permits assign, with drafts still returned", () => {
        const summary = clone(basic), ctx = { ...context, confirmedTypes: ["urn:contoso:model:usable"] };
        summary.entityShapes[0].ExistingEntityTypeIds = ctx.confirmedTypes;
        const reply = draftDoReply(summary, ctx, validateModel);
        assert.strictEqual(reply.deviceTypes[0].recommendation.action, "assign-existing-type");
        assert.strictEqual(reply.models.length, 1);
    });
    test("deterministic drafts preserve exact shapes and ask about related groups", () => {
        const summary = synthetic([[["measurement", "temperature", "number"]], [["measurement", "temperature", "number"], ["reported", "mode", "string"]]]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(reply.deviceTypes.length, 2);
        assert.deepStrictEqual(reply.deviceTypes.map(dt => dt.shapes), [["S1"], ["S2"]]);
        assert.ok(reply.questions.some(question => question.includes("different device types or versions")));
        assert.strictEqual(new Set(reply.models.map(model => model.thingModel.id)).size, 2);
    });
    test("telemetry only, twin only and empty shapes validate", () => {
        for (const summary of [synthetic([[["measurement", "value", "boolean"]]]), synthetic([[["reported", "value", "string"]]]),
            synthetic([[["desired", "value", "number", true]]]), synthetic([[]])]) {
            assert.deepStrictEqual(validateDoReply(draftDoReply(summary, context, validateModel), summary, context, validateModel).errors, []);
        }
    });
    test("nested fields and collisions preserve all names and natural suffixed keys", () => {
        const summary = synthetic([[
            ["measurement", "value", "number"], ["measurement", "valueTwin", "string"],
            ["reported", "value", "number"], ["desired", "value", "number"],
            ["measurement", "object/nested", "string"], ["reported", "object/nested", "string"], ["desired", "object/nested", "string"],
            ["measurement", "minimum", "number"]
        ]]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.ok(property(reply, "valueTwin"));
        assert.strictEqual(property(reply, "valueTwinTwin").readOnly, false, "desired and reported share one writable twin property");
        assert.ok(!property(reply, "valueDesired") && !property(reply, "valueReported"));
        const nested = object(property(reply, "object").properties);
        assert.deepStrictEqual(Object.keys(nested).sort(), ["nested", "nestedTwin"]);
        assert.strictEqual(property(reply, "minimum").type, "number");
    });
    test("shared objects keep desired descendants effectively writable in any source order", () => {
        const fields: Field[] = [["reported", "shared/state", "string"], ["measurement", "shared/temperature", "number"],
            ["desired", "shared/setpoint", "number"]];
        for (const group of [fields, fields.slice().reverse()]) {
            const summary = synthetic([group]);
            const reply = draftDoReply(summary, context, validateModel);
            assert.strictEqual(property(reply, "shared").readOnly, false);
            const children = object(property(reply, "shared").properties);
            assert.strictEqual(object(children.state).readOnly, true);
            assert.strictEqual(object(children.setpoint).readOnly, false);
            property(reply, "shared").readOnly = true;
            expectError(reply, summary, "fields.writable-ancestors");
        }
    });
    test("a reported empty-object observation cannot relock a shared desired subtree", () => {
        for (const group of [
            [["desired", "shared/setpoint", "number"], ["reported", "shared", "object"]],
            [["reported", "shared", "object"], ["desired", "shared/setpoint", "number"]]
        ] as Field[][]) {
            const summary = synthetic([group]);
            const reply = draftDoReply(summary, context, validateModel);
            assert.strictEqual(property(reply, "shared").readOnly, false);
            assert.strictEqual(object(object(property(reply, "shared").properties).setpoint).readOnly, false);
        }
    });
    test("component models link exact names and returned local filenames", () => {
        const summary = synthetic([[["measurement", "module-a/current", "number"], ["desired", "module-a/current", "number"]]], ["module-a"]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(reply.models.length, 2);
        const links = reply.models[0].thingModel.links as JsonObject[];
        assert.strictEqual(links[0].instanceName, "module-a");
        assert.strictEqual(links[0].href, "./" + reply.models[1].file);
        links[0].href = "./not-returned.tm.json";
        expectError(reply, summary, "components.links.exact");
    });
    test("all modeled enrichments have ledger entries and no units are guessed", () => {
        const reply = draftDoReply(basic, context, validateModel);
        for (const aspect of ["deviceType", "title", "description", "type"]) { assert.ok(reply.interpretations.some(item => item.aspect === aspect)); }
        assert.ok(!reply.interpretations.some(item => item.aspect === "unit"));
        reply.interpretations = reply.interpretations.filter(item => !(item.pointer === "/properties/count" && item.aspect === "title"));
        expectError(reply, basic, "interpretations.enrichment.unrecorded");
    });
    test("unrecorded unit and falsely recorded value are rejected", () => {
        const reply = draftDoReply(basic, context, validateModel);
        property(reply, "temperature").unit = "degree Celsius";
        expectError(reply, basic, "interpretations.enrichment.unrecorded");
        reply.interpretations.push({ file: reply.models[0].file, pointer: "/properties/temperature", aspect: "unit", value: "volt",
            confidence: "medium", evidence: "A hypothesis for developer review.", alternatives: [] });
        expectError(reply, basic, "interpretations.enrichment.unrecorded");
    });
    test("device semantic types and root enrichments must also be recorded", () => {
        const reply = draftDoReply(basic, context, validateModel);
        reply.models[0].thingModel["@type"] = ["tm:ThingModel", "saref:TemperatureSensor"];
        reply.models[0].thingModel["x-purpose"] = "Likely a temperature sensor";
        expectError(reply, basic, "interpretations.enrichment.unrecorded");
    });
    for (const keyword of ["minimum", "maximum", "enum", "pattern", "const", "default", "minItems", "required"]) {
        test(`constraint ${keyword} is rejected`, () => {
            const reply = draftDoReply(basic, context, validateModel);
            property(reply, "temperature")[keyword] = keyword === "enum" ? [1, 2] : 1;
            expectError(reply, basic, "models.constraints.forbidden");
        });
    }
    test("nested array-item constraints are rejected", () => {
        const summary = synthetic([[["measurement", "tags", "array"]]]);
        summary.fieldReport[0].SampleValues = ['["a","b"]'];
        const reply = draftDoReply(summary, context, validateModel);
        object(property(reply, "tags").items).enum = ["a"];
        expectError(reply, summary, "models.constraints.forbidden");
    });
    for (const keyword of ["forms", "security", "securityDefinitions", "actions"]) {
        test(`model ${keyword} is rejected`, () => {
            const reply = draftDoReply(basic, context, validateModel);
            reply.models[0].thingModel[keyword] = {};
            expectError(reply, basic, "models.forbidden");
        });
    }
    test("only top-level properties are observable", () => {
        const summary = synthetic([[["measurement", "status/temp", "number"], ["measurement", "level", "number"]]]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(property(reply, "status").observable, true);
        assert.strictEqual(object(object(property(reply, "status").properties).temp).observable, undefined);
        assert.strictEqual(property(reply, "level").observable, true);
        object(object(property(reply, "status").properties).temp).observable = true;
        expectError(reply, summary, "fields.flags");
    });
    test("telemetry null is allowed when observed unless the developer rules it out", () => {
        const summary = synthetic([[["measurement", "level", "number", true]]]);
        summary.fieldReport[0].ObservedType = "null | number";
        assert.deepStrictEqual(schemaTypes(property(draftDoReply(summary, context, validateModel), "level")), ["integer", "null"]);
        summary.decisions = { version: 1, nullable: [{ source: "measurement", path: "level", allowed: false }] };
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(property(reply, "level").type, "integer");
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
    });
    test("telemetry fields the developer marks as events become events with a data schema; invented events fail", () => {
        const summary = synthetic([[["measurement", "alarms/overheat", "boolean"], ["measurement", "level", "number"], ["reported", "mode", "string"]]]);
        summary.decisions = { version: 1, events: [{ source: "measurement", path: "alarms/overheat" }],
            fieldContext: [{ source: "measurement", path: "alarms/overheat", description: "Overheat alarm." }] };
        const reply = draftDoReply(summary, context, validateModel);
        const events = object(reply.models[0].thingModel.events);
        assert.deepStrictEqual(Object.keys(events), ["alarms_overheat"]);
        assert.strictEqual(object(events.alarms_overheat).description, "Overheat alarm.");
        assert.strictEqual(object(object(events.alarms_overheat).data).type, "boolean");
        assert.ok(!properties(reply).alarms && property(reply, "level").type === "number");
        assert.ok(reply.interpretations.some(item => item.pointer === "/events/alarms_overheat/data" && item.aspect === "type"));
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const invented = clone(reply);
        object(invented.models[0].thingModel.events).copied = clone(events.alarms_overheat);
        expectError(invented, summary, "fields.invented");
    });
    test("Copilot gets no sample values of identity and metadata fields", () => {
        const summary = synthetic([[["measurement", "serialNumber", "string"], ["measurement", "level", "number"]]]);
        summary.fieldReport[0].SampleValues = ["SN-SECRET-1"];
        summary.fieldReport[1].SampleValues = ["42"];
        const prompt = buildDoPrompt(template, summary, context);
        assert.ok(!prompt.includes("SN-SECRET-1") && prompt.includes("(not shared)") && prompt.includes("42"));
    });
    test("field dropped without exclusion is rejected", () => {
        const reply = draftDoReply(basic, context, validateModel);
        delete properties(reply).temperature;
        expectError(reply, basic, "fields.coverage");
    });
    test("integer-only numbers cannot be silently widened", () => {
        const reply = draftDoReply(basic, context, validateModel);
        property(reply, "count").type = "number";
        updateInterpretation(reply, "/properties/count", "type", "number");
        expectError(reply, basic, "fields.types");
    });
    test("measurement/reported readonly observable and desired writable are enforced", () => {
        for (const [name, flag, value] of [["temperature", "readOnly", false], ["count", "observable", false], ["setpoint", "readOnly", true]] as const) {
            const reply = draftDoReply(basic, context, validateModel);
            property(reply, name)[flag] = value;
            expectError(reply, basic, "fields.flags");
        }
    });
    test("datetime maps dates and datetime strings; arrays and unions retain type evidence", () => {
        const summary = synthetic([[["reported", "installed", "datetime"], ["reported", "lastSeen", "datetime"], ["measurement", "values", "array"],
            ["measurement", "mixed", "number", true], ["measurement", "mixed", "string"]]]);
        summary.fieldReport[0].SampleValues = ["2026-01-01"];
        summary.fieldReport[1].SampleValues = ["2026-01-01T01:02:03Z"];
        summary.fieldReport[2].SampleValues = ['[1,"two"]'];
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(property(reply, "installed").format, "date");
        assert.strictEqual(property(reply, "lastSeen").format, "date-time");
        assert.ok(Array.isArray(object(property(reply, "values").items).oneOf));
        assert.ok(Array.isArray(property(reply, "mixed").oneOf));
        delete property(reply, "values").items;
        expectError(reply, summary, "fields.types");
    });
    test("summarizer union encodings (+ in shapes, | in field reports) preserve all types including null", () => {
        const summary = synthetic([[["measurement", "mixed", "number+null+string"], ["measurement", "empty", "null"]]]);
        summary.fieldReport[0].ObservedType = "null | number | string";
        const reply = draftDoReply(summary, context, validateModel);
        const branches = property(reply, "mixed").oneOf as JsonObject[];
        assert.deepStrictEqual(branches.map(branch => branch.type).sort(), ["null", "number", "string"]);
        property(reply, "mixed").oneOf = branches.filter(branch => branch.type !== "null");
        expectError(reply, summary, "fields.types");
    });
    test("safe basename-only files and unique filenames/IDs are required", () => {
        for (const name of ["../x.tm.json", "folder\\x.tm.json", "folder/x.tm.json", "C:\\x.tm.json", "CON.tm.json", "nul.any.tm.json", "x.json", ".tm.json", "x..tm.json"]) {
            assert.strictEqual(safeModelFile(name), false, name);
        }
        assert.strictEqual(safeModelFile("good-model.tm.json"), true);
        const reply = draftDoReply(basic, context, validateModel);
        reply.models.push(clone(reply.models[0]));
        expectError(reply, basic, "models.files.unique");
        expectError(reply, basic, "models.ids.unique");
    });
    test("reserved, long and colliding component filenames produce safe unique drafts", () => {
        const long = "a".repeat(200);
        const summary = synthetic([[["measurement", long + "/value", "number"], ["measurement", "con/value", "number"],
            ["measurement", "a.b/value", "number"], ["measurement", "a-b/value", "number"]]], [long, "con", "a.b", "a-b"]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.ok(reply.models.every(model => safeModelFile(model.file)));
        assert.strictEqual(new Set(reply.models.map(model => model.file)).size, 5);
    });
    test("empty-object observations and nested leaves retain both fields irrespective of order", () => {
        for (const group of [
            [["reported", "object/leaf", "number"], ["reported", "object", "object"]],
            [["reported", "object", "object"], ["reported", "object/leaf", "number"]]
        ] as Field[][]) {
            const summary = synthetic([group]);
            const reply = draftDoReply(summary, context, validateModel);
            assert.strictEqual(object(property(reply, "object").properties).leaf !== undefined, true);
        }
    });
    test("prototype-like customer field names are preserved without prototype mutation", () => {
        const summary = synthetic([[["measurement", "__proto__/constructor", "number"], ["reported", "toString", "boolean"]]]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(object(property(reply, "__proto__").properties), "constructor"), true);
        assert.strictEqual(property(reply, "toString").type, "boolean");
        assert.deepStrictEqual(validateDoReply(JSON.stringify(reply), summary, context, validateModel).errors, []);
    });
    test("malformed contracts and JSON errors never echo reply contents", () => {
        for (const input of ['{"customer":"urn:azureiot:adr:secret"', "secret not json", [], { models: [] }, null, 42]) {
            const result = validateDoReply(input, basic, context, validateModel);
            assert.ok(result.errors.length);
            assert.ok(!JSON.stringify(result.errors).includes("secret"));
        }
        const reply = draftDoReply(basic, context, validateModel);
        reply.questions.push("urn:azureiot:adr:private:secret");
        expectError(reply, basic, "reply.device-identifiers.forbidden");
        reply.interpretations[0].alternatives = undefined;
        expectError(reply, basic, "interpretations.contract");
    });
    test("strict one-object parser tolerates JSON code fences but rejects surrounding prose", () => {
        const raw = JSON.stringify(draftDoReply(basic, context, validateModel));
        assert.ok(validateDoReply("```json\n" + raw + "\n```", basic, context, validateModel).reply);
        assert.deepStrictEqual(validateDoReply("Here is your model: " + raw, basic, context, validateModel).errors, ["reply.json.invalid"]);
    });
    test("array item type loss and dropped union branches are rejected", () => {
        const summary = synthetic([[["measurement", "values", "array"]]]);
        summary.fieldReport[0].SampleValues = ['[1,"two",true]'];
        const reply = draftDoReply(summary, context, validateModel);
        object(property(reply, "values").items).oneOf = [{ type: "number" }, { type: "string" }];
        expectError(reply, summary, "fields.types");
    });
    test("exclusions and classifications are scoped per device type, not shared globally", () => {
        const summary = synthetic([[["measurement", "timestamp", "datetime"]], [["measurement", "timestamp", "datetime"]]]);
        const reply = draftDoReply(summary, context, validateModel);
        assert.strictEqual(reply.excluded.length, 2);
        reply.excluded.pop();
        expectError(reply, summary, "fields.coverage");
        reply.fieldClassifications.push(clone(reply.fieldClassifications[0]));
        expectError(reply, summary, "fields.classification.exact");
    });
    test("official model validator failures are sanitized", () => {
        const reply = draftDoReply(basic, context, validateModel);
        const result = validateDoReply(reply, basic, context, () => [{ pointer: "/private/path", message: "urn:azureiot:adr:customer:secret" }]);
        assert.deepStrictEqual(result.errors, ["models.official-schema"]);
    });
    const source: PromptSource = { template, reference };
    /** A fake Copilot answer describing every field id the prompt asks about. */
    function answer(prompt: string, extra: JsonObject = {}): string {
        const evidence = prompt.slice(prompt.indexOf("# DATA SUMMARY"));
        const ids = [...new Set([...evidence.matchAll(/^\| (F\d+) \|/gm)].map(match => match[1]))];
        return JSON.stringify({ fields: ids.map(id => ({ id, title: "Described " + id, description: "Likely field " + id + ".", unit: "volt",
            confidence: "medium", evidence: "Name and range." })), suggestions: [], deviceTypes: [], components: [], questions: [], additions: [], ...extra });
    }
    const many = synthetic([Array.from({ length: 100 }, (_value, index): Field => ["measurement", "value" + index, "number"])]);
    test("fields are split into balanced parts with stable ids; each prompt lists only its part", () => {
        const fields = promptFields(many);
        assert.deepStrictEqual([fields.length, fields[0].id, fields[99].id], [100, "F1", "F100"]);
        const parts = promptParts(fields);
        assert.deepStrictEqual(parts.map(part => part.length), [50, 50]);
        assert.deepStrictEqual(promptParts([]).map(part => part.length), [0]);
        const second = buildDoPrompt(template, many, context, undefined, { fields: parts[1], index: 1, count: 2 });
        const evidence = second.slice(second.indexOf("# DATA SUMMARY"));
        assert.ok(evidence.includes("| F51 | measurement | value50 |") && !evidence.includes("| F1 | measurement |"));
        assert.ok(second.includes("Part 2 of 2. Return one \"fields\" entry for each of the 50 fields in the FIELDS table (F51 to F100)."));
        assert.ok(second.includes("return empty arrays for them"));
        assert.ok(evidence.includes("## DEVICE TYPES (fixed") && evidence.includes("| Device 1 | S1 | 1 |"));
        assert.ok(!evidence.includes("Fields (source:path:type)"), "shapes no longer repeat every field");
    });
    test("an answer's unusable entries are dropped; contract problems ask for a repair", () => {
        const fields = promptFields(basic);
        const scope = { fields, first: true, deviceTypes: [{ name: "Device 1", components: [] }], fixedClasses: new Set<string>(), instructed: false };
        const checked = checkEnrichment(JSON.stringify({ fields: [
            { id: "F1", title: "Temperature", unit: "degree Celsius", format: "uri", class: "measurement", confidence: "high", evidence: "Name." },
            { id: "F2", title: "Count", unit: "count", confidence: "maybe", evidence: "Name." },
            { id: "F9", title: "Unknown", confidence: "low", evidence: "Invented." },
            { id: "F1", title: "Duplicate", confidence: "low", evidence: "Again." },
        ], deviceTypes: [{ name: "Device 1", title: "Thermostat", description: "A room thermostat.", confidence: "medium", evidence: "Fields." },
            { name: "Other", title: "Other", confidence: "low", evidence: "Invented." }],
        additions: [{ deviceType: "Device 1", name: "battery", type: "number", title: "Battery", description: "Battery.", rationale: "Asked." }] }), scope);
        assert.deepStrictEqual(checked.errors, []);
        const temperature = checked.enrichment.fields.get(JSON.stringify(["measurement", "temperature"]));
        assert.deepStrictEqual([temperature.title, temperature.unit, temperature.format, temperature.class], ["Temperature", "degree Celsius", undefined, "measurement"]);
        assert.strictEqual(checked.enrichment.fields.size, 1);
        assert.deepStrictEqual([...checked.enrichment.deviceTypes.keys()], ["Device 1"]);
        assert.deepStrictEqual(checked.enrichment.additions, [], "additions need instructions");
        assert.strictEqual(checked.dropped, 5);
        assert.deepStrictEqual(checkEnrichment("not json", scope).errors, ["reply.json.invalid"]);
        assert.deepStrictEqual(checkEnrichment("{}", scope).errors, ["reply.fields.required"]);
        assert.deepStrictEqual(checkEnrichment(JSON.stringify({ fields: [{ id: "F1", confidence: "high", evidence: "x" }] }), scope).errors, ["reply.fields.unusable"]);
        assert.deepStrictEqual(checkEnrichment(JSON.stringify({ fields: [], note: "urn:azureiot:adr:private:secret" }), scope).errors, ["reply.device-identifiers.forbidden"]);
        const fixed = checkEnrichment(JSON.stringify({ fields: [{ id: "F1", title: "T", class: "diagnostic", confidence: "high", evidence: "x" }] }),
            { ...scope, fixedClasses: new Set([JSON.stringify(["measurement", "temperature"])]) });
        assert.strictEqual(fixed.enrichment.fields.get(JSON.stringify(["measurement", "temperature"])).class, undefined, "developer classes stay fixed");
        const later = checkEnrichment(JSON.stringify({ fields: [{ id: "F1", title: "T", confidence: "high", evidence: "x" }],
            deviceTypes: [{ name: "Device 1", title: "X", confidence: "high", evidence: "x" }] }), { ...scope, first: false });
        assert.strictEqual(later.enrichment.deviceTypes.size, 0, "only part 1 describes device types");
    });
    test("titles and descriptions are plain statements: uncertainty words are removed", () => {
        const cases: [string, string | undefined][] = [
            ["Likely the GPS latitude of the device.", "The GPS latitude of the device."],
            ["Most likely the supply voltage.", "The supply voltage."],
            ["Battery voltage, likely in volts.", "Battery voltage, in volts."],
            ["Fan speed (possibly percent of maximum).", "Fan speed (percent of maximum)."],
            ["Probably, the number of messages sent.", "The number of messages sent."],
            ["The value appears to be the room temperature.", "The value is the room temperature."],
            ["Readings seem to be in hectopascal, approximately sea-level pressure.", "Readings are in hectopascal, sea-level pressure."],
            ["Temperature of the unit, unlikely to change.", "Temperature of the unit, unlikely to change."],
            ["pH value of the tank.", "pH value of the tank."],
            ["Likely", undefined],
        ];
        for (const [input, expected] of cases) { assert.strictEqual(plainStatement(input), expected, input); }
        const summary = clone(basic);
        const checked = checkEnrichment(JSON.stringify({ fields: [
            { id: "F1", title: "Likely temperature", description: "Probably the room temperature.", confidence: "low", evidence: "Name." }],
        deviceTypes: [{ name: "Device 1", title: "Thermostat", description: "Likely a room thermostat.", confidence: "medium", evidence: "Fields." }] }),
        { fields: promptFields(summary), first: true, deviceTypes: [{ name: "Device 1", components: [] }], fixedClasses: new Set<string>(), instructed: false });
        const field = [...checked.enrichment.fields.values()][0];
        assert.deepStrictEqual([field.title, field.description, field.confidence], ["Temperature", "The room temperature.", "low"]);
        assert.strictEqual(checked.enrichment.deviceTypes.get("Device 1").description, "A room thermostat.");
    });
    test("descriptions are applied to the extension's own models; developer facts win and guesses keep their confidence", () => {
        const summary = clone(basic);
        summary.decisions = { version: 1, fieldContext: [{ source: "desired", path: "setpoint", unit: "kelvin", description: "Target temperature." }] };
        const enrichment = checkEnrichment(JSON.stringify({ fields: [
            { id: "F1", title: "Room temperature", description: "Likely the room temperature.", unit: "degree Celsius", confidence: "medium", evidence: "Name.", alternatives: ["kelvin"] },
            { id: "F2", title: "Message counter", class: "message-metadata", confidence: "high", evidence: "Always increasing." },
            { id: "F3", title: "Setpoint", description: "Copilot text.", unit: "degree Celsius", confidence: "low", evidence: "Name." },
        ], suggestions: [{ id: "F1", kind: "range", proposedValue: [-40, 85], confidence: "low", rationale: "Sensor limits." }],
        deviceTypes: [{ name: "Device 1", title: "Thermostat", description: "A room thermostat.", confidence: "medium", evidence: "Fields." }],
        questions: ["Celsius or Fahrenheit?"] }), { fields: promptFields(summary), first: true, deviceTypes: [{ name: "Device 1", components: [] }],
            fixedClasses: new Set<string>(), instructed: false }).enrichment;
        const reply = draftDoReply(summary, context, validateModel, enrichment);
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const model = reply.models[0].thingModel;
        assert.deepStrictEqual([model.title, model.description], ["Thermostat", "A room thermostat."]);
        assert.deepStrictEqual([property(reply, "temperature").title, property(reply, "temperature").unit], ["Room temperature", "degree Celsius"]);
        assert.strictEqual(property(reply, "temperature").description, "The room temperature.", "uncertainty words are removed; confidence stays in interpretations");
        assert.deepStrictEqual([property(reply, "setpoint").unit, property(reply, "setpoint").description, property(reply, "setpoint").title], ["kelvin", "Target temperature.", "Setpoint"]);
        assert.ok(!properties(reply).count, "Copilot's message-metadata class leaves the field out");
        assert.strictEqual(reply.excluded[0].reason, "Copilot classified this field as message metadata: Always increasing.");
        const unit = reply.interpretations.find(item => item.pointer === "/properties/temperature" && item.aspect === "unit");
        assert.deepStrictEqual([unit.confidence, unit.evidence, unit.alternatives], ["medium", "Name.", ["kelvin"]]);
        const fact = reply.interpretations.find(item => item.pointer === "/properties/setpoint" && item.aspect === "unit");
        assert.strictEqual(fact.confidence, "high");
        assert.deepStrictEqual(reply.suggestions.map(item => [item.pointer, item.kind, item.proposedValue]), [["/properties/temperature", "range", [-40, 85]]]);
        assert.strictEqual(reply.deviceTypes[0].confidence, "medium");
        assert.strictEqual(reply.questions[0], "Celsius or Fahrenheit?");
    });
    test("instruction-requested additions become declared properties of the right model", () => {
        const instructed = { ...context, instructions: "add a battery level" };
        const summary = synthetic([[["measurement", "temperature", "number"], ["measurement", "thermostat/fanSpeed", "number"]]], ["thermostat"]);
        const scope = { fields: promptFields(summary), first: true, deviceTypes: [{ name: "Device 1", components: ["thermostat"] }],
            fixedClasses: new Set<string>(), instructed: true };
        const enrichment = checkEnrichment(JSON.stringify({ fields: [{ id: "F1", title: "Temperature", confidence: "high", evidence: "Name." }], additions: [
            { deviceType: "Device 1", name: "batteryLevel", type: "number", title: "Battery level", description: "Remaining charge.", unit: "percent", rationale: "Asked for battery." },
            { deviceType: "Device 1", component: "thermostat", name: "mode", type: "string", writable: true, title: "Mode", description: "Mode.", rationale: "Asked." },
            { deviceType: "Device 1", name: "temperature", type: "number", title: "Clash", description: "Exists.", rationale: "Asked." },
            { deviceType: "Device 1", name: "constructor", type: "number", title: "Bad", description: "Bad.", rationale: "Asked." },
        ] }), scope).enrichment;
        const reply = draftDoReply(summary, instructed, validateModel, enrichment);
        assert.deepStrictEqual(validateDoReply(reply, summary, instructed, validateModel).errors, []);
        const main = reply.models.find(model => model.role === "main"), component = reply.models.find(model => model.role === "component");
        assert.deepStrictEqual(object(object(main.thingModel.properties).batteryLevel), { type: "number", title: "Battery level", description: "Remaining charge.",
            unit: "percent", readOnly: true, observable: true });
        assert.strictEqual(object(object(component.thingModel.properties).mode).readOnly, false);
        assert.strictEqual(object(object(main.thingModel.properties).temperature).title, "Temperature", "existing properties are never replaced");
        assert.deepStrictEqual(reply.requestedAdditions.map(item => [item.file, item.pointer, item.instruction]),
            [[main.file, "/properties/batteryLevel", "add a battery level"], [component.file, "/properties/mode", "add a battery level"]]);
        assert.ok(reply.interpretations.filter(item => item.pointer === "/properties/batteryLevel").every(item => item.confidence === "low"));
        assert.ok(!draftDoReply(summary, context, validateModel, enrichment).requestedAdditions, "no additions without instructions");
    });
    test("every part is asked once when answers are valid; Copilot's text lands in the models", async () => {
        const prompts: string[] = [], progress: string[] = [];
        const result = await generateDoReply(many, context, validateModel, source, async prompt => { prompts.push(prompt); return answer(prompt); }, undefined,
            message => progress.push(message));
        assert.deepStrictEqual([result.source, result.attempts, result.described, result.fields, result.failures.map(failure => failure.message)], ["copilot", 2, 100, 100, []]);
        assert.ok(prompts.every(prompt => prompt.includes("# REFERENCE EXAMPLE (not the developer's data)")));
        assert.deepStrictEqual(progress, ["Part 1 of 2: Copilot is describing 50 fields", "Part 2 of 2: Copilot is describing 50 fields"]);
        assert.deepStrictEqual([property(result.reply, "value70").title, property(result.reply, "value70").unit], ["Described F71", "volt"]);
    });
    test("a part is repaired with safe failed checks only; a part that keeps failing keeps rule-based text", async () => {
        const seen: string[] = [];
        const result = await generateDoReply(many, context, validateModel, source, async prompt => {
            seen.push(prompt);
            if (prompt.includes("Part 1 of 2")) { return seen.length === 1 ? '{"private":"urn:azureiot:adr:secret:customer"}' : answer(prompt); }
            return "invalid customer-specific text";
        });
        assert.strictEqual(result.source, "copilot");
        assert.strictEqual(result.attempts, 5);
        assert.ok(seen[1].includes("# REPAIR") && seen[1].includes("reply.device-identifiers.forbidden") && !seen[1].includes("secret:customer"));
        assert.strictEqual(result.described, 50);
        assert.deepStrictEqual(result.failures.map(failure => failure.message), ["Copilot described 50 of 100 fields; the others keep rule-based titles and descriptions.",
            "Copilot's answer for part 2 could not be used (reply.json.invalid)."]);
        assert.strictEqual(property(result.reply, "value70").title, "Value70");
        assert.ok(!result.failures.map(failure => failure.message).join(" ").includes("customer-specific"));
    });
    test("if the first part never works, later parts are not asked and the draft is deterministic", async () => {
        let calls = 0;
        const result = await generateDoReply(many, context, validateModel, source, async () => { calls++; return "invalid"; });
        assert.deepStrictEqual([calls, result.attempts, result.source, result.described], [3, 3, "deterministic", 0]);
        assert.deepStrictEqual(validateDoReply(result.reply, many, context, validateModel).errors, []);
        assert.deepStrictEqual(result.failures, [{ code: "answer-unusable", message: "Copilot's answer for part 1 could not be used (reply.json.invalid)." }]);
    });
    test("provider unavailable and request failures are explicit and safe; failures stop further parts", async () => {
        const unavailable = await generateDoReply(basic, context, validateModel, source);
        assert.deepStrictEqual([unavailable.attempts, unavailable.failures], [0, [{ code: "copilot-unavailable", message: copilotUnavailable }]]);
        const failure = await generateDoReply(basic, context, validateModel, source, async () => { throw new Error("urn:azureiot:adr:private:secret"); });
        assert.deepStrictEqual([failure.source, failure.failures], ["deterministic", [{ code: "request-failed", message: "Copilot could not complete the request." }]]);
        let calls = 0;
        const limited = await generateDoReply(many, context, validateModel, source, async prompt => {
            if (++calls === 2) { throw new RequestFailure("Copilot did not answer within 3 minutes."); }
            return answer(prompt);
        });
        assert.deepStrictEqual([limited.source, calls, limited.described], ["copilot", 2, 50]);
        assert.ok(limited.failures.some(item => item.code === "request-failed" && item.message === "Copilot did not answer within 3 minutes."));
    });
    test("cancellation propagates before requests, during response, and provider cancellation", async () => {
        await assert.rejects(generateDoReply(basic, context, validateModel, source, undefined, { isCancellationRequested: true }), GenerationCancelled);
        const token = { isCancellationRequested: false };
        await assert.rejects(generateDoReply(basic, context, validateModel, source, async () => { token.isCancellationRequested = true; return "{}"; }, token), GenerationCancelled);
        await assert.rejects(generateDoReply(basic, context, validateModel, source, async () => { throw new GenerationCancelled(); }), GenerationCancelled);
    });
    test("generation refuses unsafe prompts without invoking provider", async () => {
        let called = false;
        await assert.rejects(generateDoReply(basic, context, validateModel, { template: "urn:azureiot:adr:private:secret" }, async () => { called = true; return "{}"; }));
        assert.strictEqual(called, false);
    });
});

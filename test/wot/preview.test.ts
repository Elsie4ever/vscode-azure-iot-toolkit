// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { draftDoReply, GenerationContext, validateDoReply } from "../../src/wot/core/ai/doGeneration";
import { checkEnrichment, promptFields } from "../../src/wot/core/ai/enrichment";
import { createReviewNotes, hintsFor, jsonPath } from "../../src/wot/core/ai/review";
import { JsonObject } from "../../src/wot/core/detect";
import { buildModelPreview, componentLinks } from "../../src/wot/core/preview";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { DataSummary } from "../../src/wot/core/summary/model";
import { createModelValidator } from "../../src/wot/core/validate";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const validateModel = createModelValidator(JSON.parse(read("resources\\wot\\tm-json-schema-validation.json")));
const codec = createDataSummaryCodec(JSON.parse(read("resources\\wot\\data-summary.schema.json")));
const context: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const fabric = (): DataSummary => codec.parse(read("resources\\wot\\prompts\\reference\\fabric-example.data-summary.json"));
const scope = (summary: DataSummary) => ({ fields: promptFields(summary), first: true, deviceTypes: [{ name: "Device 1", components: ["powerModule", "thermostat"] }],
    fixedClasses: new Set<string>(), instructed: false });
const id = (summary: DataSummary, source: string, fieldPath: string): string => promptFields(summary).find(field => field.source === source && field.path === fieldPath).id;

/** A Copilot answer describing two fields, with a unit guess and ranges at different confidence levels. */
function enriched(summary: DataSummary, ranges: { [path: string]: [unknown, string] }) {
    const humidity = id(summary, "measurement", "humidity"), fan = id(summary, "measurement", "thermostat/fanSpeed");
    return checkEnrichment(JSON.stringify({
        fields: [{ id: humidity, title: "Relative humidity", description: "Relative humidity of the room air.", unit: "percent", confidence: "high", evidence: "Name and 40-60 values." },
            { id: fan, title: "Fan speed", description: "Likely fan speed as a share of maximum.", unit: "percent", confidence: "low", evidence: "0-100 integers." }],
        suggestions: Object.entries(ranges).map(([fieldPath, [proposedValue, confidence]]) => ({ id: id(summary, "measurement", fieldPath), kind: "range",
            proposedValue, confidence, rationale: "Percent is 0 to 100." })),
    }), scope(summary)).enrichment;
}
const property = (model: JsonObject, key: string): JsonObject => (model.properties as { [key: string]: JsonObject })[key];

suite("WoT model preview and limits", () => {
    test("standard semantic terms are no longer kept or offered, even from older review notes", () => {
        const summary = fabric();
        const humidity = id(summary, "measurement", "humidity");
        const enrichment = checkEnrichment(JSON.stringify({ fields: [
            { id: humidity, title: "Relative humidity", semanticType: "saref:Humidity", confidence: "high", evidence: "Name and 40-60 values." }] }), scope(summary)).enrichment;
        assert.ok(!("semanticType" in enrichment.fields.get(JSON.stringify(["measurement", "humidity"]))));
        const reply = draftDoReply(summary, context, validateModel, enrichment);
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const main = reply.models.find(model => model.role === "main");
        assert.strictEqual(property(main.thingModel, "humidity")["@type"], undefined);
        const notes = createReviewNotes(reply, "copilot", "models")[0].notes;
        notes.suggestions.push({ file: main.file, pointer: "/properties/humidity", kind: "semantic" as never, proposedValue: "saref:Humidity",
            confidence: "high", rationale: "Saved before semantic terms were removed.", evidence: "Old notes." });
        assert.ok(!hintsFor(main.thingModel, main.file, notes).some(hint => hint.message.includes("saref")));
        assert.deepStrictEqual(jsonPath("/properties/a~1b"), ["properties", "a/b"]);
        const preview = buildModelPreview({ file: main.file, text: JSON.stringify(main.thingModel) }, [], notes, validateModel);
        assert.ok(!("tags" in preview.models[0].cards.find(card => card.key === "humidity")));
    });
    test("a high-confidence physical range becomes minimum/maximum; other ranges stay suggestions", () => {
        const summary = fabric();
        const reply = draftDoReply(summary, context, validateModel, enriched(summary, { humidity: [[0, 100], "high"], "thermostat/fanSpeed": [[0, 100], "medium"] }));
        assert.deepStrictEqual(validateDoReply(reply, summary, context, validateModel).errors, []);
        const main = reply.models.find(model => model.role === "main"), thermostat = reply.models.find(model => model.file.includes("thermostat"));
        assert.deepStrictEqual([property(main.thingModel, "humidity").minimum, property(main.thingModel, "humidity").maximum], [0, 100]);
        const recorded = reply.interpretations.find(item => item.pointer === "/properties/humidity" && item.aspect === "minimum");
        assert.deepStrictEqual([recorded.origin, recorded.confidence], ["copilot", "high"]);
        assert.strictEqual(property(thermostat.thingModel, "fanSpeed").minimum, undefined);
        assert.deepStrictEqual(reply.suggestions.filter(item => item.kind === "range").map(item => item.pointer), ["/properties/fanSpeed"]);
    });
    test("ranges that are only the observed range, exclude observed values, or are malformed are never written", () => {
        const summary = fabric();
        const observed = summary.fieldReport.find(row => row.Source === "measurement" && row.Path === "humidity");
        for (const range of [[observed.MinValue, observed.MaxValue], [0, 10], [100, 0], ["0", "100"], { minimum: 0 }]) {
            const reply = draftDoReply(summary, context, validateModel, enriched(summary, { humidity: [range, "high"] }));
            const main = reply.models.find(model => model.role === "main");
            assert.strictEqual(property(main.thingModel, "humidity").minimum, undefined, JSON.stringify(range));
            assert.ok(reply.suggestions.some(item => item.pointer === "/properties/humidity" && item.kind === "range"), "kept as a suggestion");
        }
        const draft = draftDoReply(summary, context, validateModel);
        const unrecorded = clone(draft), main = unrecorded.models.find(model => model.role === "main");
        Object.assign(property(main.thingModel, "humidity"), { minimum: 0, maximum: 100 });
        for (const aspect of ["minimum", "maximum"]) {
            unrecorded.interpretations.push({ file: main.file, pointer: "/properties/humidity", aspect, value: aspect === "minimum" ? 0 : 100,
                confidence: "medium", evidence: "Not sure.", alternatives: [], origin: "copilot" });
        }
        assert.ok(validateDoReply(unrecorded, summary, context, validateModel).errors.includes("models.constraints.forbidden"), "only recorded high-confidence limits");
    });
    test("notes record each property's data source and who described it", () => {
        const summary = fabric();
        const reply = draftDoReply(summary, context, validateModel, enriched(summary, {}));
        const notes = createReviewNotes(reply, "copilot", "models")[0].notes;
        const find = (fieldPath: string) => notes.properties.find(item => item.pointer === fieldPath);
        assert.deepStrictEqual(find("/properties/humidity"), { file: reply.models[0].file, pointer: "/properties/humidity", source: "measurement", origin: "copilot", confidence: "high" });
        assert.strictEqual(find("/properties/fanSpeed").confidence, "low");
        assert.strictEqual(find("/properties/serialNumber").origin, "rules");
        assert.strictEqual(find("/properties/serialNumber").source, "reported");
    });
    test("the preview shows the main model with its components, sources, confidence, hints and problems", () => {
        const summary = fabric();
        const reply = draftDoReply(summary, context, validateModel, enriched(summary, {}));
        const notes = createReviewNotes(reply, "copilot", "models")[0].notes;
        const text = (file: string): string => JSON.stringify(reply.models.find(model => model.file === file).thingModel, null, 2);
        const main = reply.models.find(model => model.role === "main");
        const links = componentLinks(text(main.file));
        assert.deepStrictEqual(links.map(link => link.instanceName).sort(), ["powerModule", "thermostat"]);
        const preview = buildModelPreview({ file: main.file, text: text(main.file) }, links.map(link => ({ file: link.file, text: text(link.file) })), notes, validateModel);
        assert.deepStrictEqual([preview.models.length, preview.totals.components, preview.totals.problems, preview.notes], [3, 2, 0, true]);
        assert.strictEqual(preview.totals.properties, notes.properties.length, "one card per modeled field, nested ones included");
        const humidity = preview.models[0].cards.find(card => card.key === "humidity");
        assert.deepStrictEqual([humidity.title, humidity.unit, humidity.source, humidity.origin, humidity.confidence, humidity.writable, humidity.hints],
            ["Relative humidity", "percent", "measurement", "copilot", "high", false, []]);
        const thermostat = preview.models.find(model => model.instanceName === "thermostat");
        const fan = thermostat.cards.find(card => card.key === "fanSpeed");
        assert.deepStrictEqual([fan.confidence, fan.hints.length > 0, thermostat.hints > 0], ["low", true, true], "low-confidence guesses are hints in the preview too");
        const latitude = preview.models[0].cards.find(card => card.parents.join("/") === "gpsLocation");
        assert.ok(latitude && latitude.pointer.startsWith("/properties/gpsLocation/properties/"), "nested fields get their own cards");
        const edited = JSON.parse(text(main.file));
        delete edited.id;
        edited.properties.handAdded = { type: "boolean", title: "Hand added", readOnly: false };
        const after = buildModelPreview({ file: main.file, text: JSON.stringify(edited) }, [], notes, validateModel);
        assert.ok(after.models[0].problems[0].includes("absolute id"));
        assert.deepStrictEqual(after.models.slice(1).map(model => model.error), ["The model file was not found.", "The model file was not found."]);
        const added = after.models[0].cards.find(card => card.key === "handAdded");
        assert.deepStrictEqual([added.source, added.origin, added.writable], ["desired", "unknown", true]);
        const broken = buildModelPreview({ file: main.file, text: "{ not json" }, [], undefined, validateModel);
        assert.deepStrictEqual([broken.models.length, broken.models[0].error, broken.notes], [1, "The JSON cannot be read right now; fix the syntax to update the preview.", false]);
    });
});

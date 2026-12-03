// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { draftDoReply, GenerationContext, Suggestion } from "../../src/wot/core/ai/doGeneration";
import { createReviewNotes, hintsFor, isReviewNotes, jsonPath, ReviewNotes, suggestionEdits, worthChecking } from "../../src/wot/core/ai/review";
import { JsonObject } from "../../src/wot/core/detect";
import { createDataSummaryCodec } from "../../src/wot/core/summary/codec";
import { createModelValidator } from "../../src/wot/core/validate";

const root = path.resolve(__dirname, "../../..");
const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
const codec = createDataSummaryCodec(JSON.parse(read("resources\\wot\\data-summary.schema.json")));
const validateModel = createModelValidator(JSON.parse(read("resources\\wot\\tm-json-schema-validation.json")));
const context: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };
const summary = codec.parse(read("resources\\wot\\prompts\\reference\\fabric-example.data-summary.json"));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const properties = (model: JsonObject): { [name: string]: JsonObject } => model.properties as { [name: string]: JsonObject };

suite("WoT model review hints", () => {
    const reply = draftDoReply(summary, context, validateModel);
    const main = reply.models.find(model => model.role === "main");
    const copilotNotes = (): ReviewNotes => clone(createReviewNotes(reply, "copilot", "wot/models", "2026-11-13T00:00:00Z")[0].notes);
    const suggestion = (kind: Suggestion["kind"], proposedValue: unknown, pointer = "/properties/humidity"): Suggestion => ({
        file: main.file, pointer, kind, proposedValue, confidence: "medium", rationale: "Because.", evidence: "Observed." });

    test("notes are kept per device type; rule-based drafts keep suggestions but no guesses", () => {
        const [entry, ...rest] = createReviewNotes(reply, "deterministic", "wot/models");
        assert.strictEqual(rest.length, 0);
        assert.strictEqual(entry.file, "device-1.json");
        assert.ok(isReviewNotes(entry.notes));
        assert.deepStrictEqual(entry.notes.models, reply.models.map(model => model.file));
        assert.deepStrictEqual([entry.notes.interpretations.length, entry.notes.assignmentScope], [0, "all-shape-devices"]);
        assert.ok(entry.notes.suggestions.length > 0);
        assert.deepStrictEqual(copilotNotes().interpretations, [], "rule-based text in a Copilot draft is not a guess");
        const guessed = clone(reply);
        guessed.interpretations.push({ file: main.file, pointer: "/properties/humidity", aspect: "unit", value: "percent", confidence: "low",
            evidence: "Values 40 to 60.", alternatives: [], origin: "copilot" },
        { file: main.file, pointer: "/properties/temperature", aspect: "unit", value: "degree Celsius", confidence: "high", evidence: "Name.", alternatives: [], origin: "copilot" },
        { file: main.file, pointer: "/properties/humidity", aspect: "title", value: "Humidity", confidence: "high", evidence: "Name.", alternatives: [], origin: "copilot" });
        assert.deepStrictEqual(createReviewNotes(guessed, "copilot", "wot/models")[0].notes.interpretations.map(item => item.aspect), ["unit"]);
    });

    test("only low-confidence guesses that are still in the model become hints", () => {
        assert.deepStrictEqual([worthChecking({ aspect: "unit", confidence: "high" }), worthChecking({ aspect: "unit", confidence: "medium" }),
            worthChecking({ aspect: "unit", confidence: "low" }), worthChecking({ aspect: "title", confidence: "high" }),
            worthChecking({ aspect: "description", confidence: "low" }), worthChecking({ aspect: "type", confidence: "low" }),
            worthChecking({ aspect: "format", confidence: "high" }), worthChecking({ aspect: "format", confidence: "low" })], [false, false, true, false, true, false, false, true]);
        const notes = copilotNotes();
        notes.interpretations = [
            { file: main.file, pointer: "/properties/humidity", aspect: "unit", value: "percent", confidence: "low", evidence: "0-100 values.", alternatives: ["ratio"] },
            { file: main.file, pointer: "/properties/humidity", aspect: "title", value: properties(main.thingModel).humidity.title, confidence: "high", evidence: "name", alternatives: [] },
        ];
        notes.suggestions = [];
        const model = clone(main.thingModel);
        properties(model).humidity.unit = "percent";
        const hints = hintsFor(model, main.file, notes);
        assert.deepStrictEqual(hints.map(hint => [hint.kind, hint.pointer, hint.index]), [["guess", "/properties/humidity/unit", 0]]);
        assert.ok(hints[0].message.includes("Copilot guessed this unit (low confidence): 0-100 values. Alternatives: ratio."));
        properties(model).humidity.unit = "relative humidity percent";
        assert.deepStrictEqual(hintsFor(model, main.file, notes), []);
        assert.deepStrictEqual(hintsFor(main.thingModel, "other.tm.json", notes), []);
    });

    test("suggestions become hints with the edits their quick fix makes", () => {
        const notes = copilotNotes();
        notes.interpretations = [];
        notes.suggestions = [suggestion("range", [0, 100]), suggestion("enum", ["a", "b"]), suggestion("exclude", true), suggestion("rename", "rh"),
            suggestion("range", [0, 1], "/properties/missing")];
        const hints = hintsFor(main.thingModel, main.file, notes);
        assert.deepStrictEqual(hints.map(hint => [hint.index, hint.applyLabel]),
            [[0, "Add range 0 to 100"], [1, "Add allowed values a, b"], [2, "Remove this property"], [3, undefined]]);
        assert.ok(hints[0].message.startsWith("Copilot suggests the range 0 to 100 (medium confidence)."));
        assert.deepStrictEqual(suggestionEdits(suggestion("range", { min: 1, max: 9 })),
            [{ path: ["properties", "humidity", "minimum"], value: 1 }, { path: ["properties", "humidity", "maximum"], value: 9 }]);
        assert.deepStrictEqual(suggestionEdits(suggestion("exclude", true)), [{ path: ["properties", "humidity"], value: undefined }]);
        assert.strictEqual(suggestionEdits(suggestion("range", "0 to 100")), undefined);
        assert.deepStrictEqual(jsonPath("/properties/a~1b/properties/c~0d"), ["properties", "a/b", "properties", "c~d"]);
        const deterministic = clone(createReviewNotes(reply, "deterministic", "wot/models")[0].notes);
        assert.ok(hintsFor(main.thingModel, main.file, deterministic).every(hint => hint.message.startsWith("Suggestion: removing this property")));
    });
});

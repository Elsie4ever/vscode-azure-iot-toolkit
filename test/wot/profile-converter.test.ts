// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import { checkAiOutput, enrichModel } from "../../src/wot/core/ai/enrich";
import { buildPrompt } from "../../src/wot/core/ai/prompt";
import { convertProfileGroup, profileModelStem } from "../../src/wot/core/converter/profile";
import { JsonObject } from "../../src/wot/core/detect";
import { profileTelemetry } from "../../src/wot/core/profile/profile";
import { validateModel } from "./foundation.test";

async function fixture() {
    return profileTelemetry([{ name: "private-name.jsonl", async *records() {
        for (let index = 0; index < 40; index++) {
            yield { headers: {
                cloudEvents_subject: "private-device-identity", cloudEvents_source: "/private-subscription-hub",
                privateApplicationValue: "sensitive-header-value",
            }, payload: {
                temperature: 20 + index / 2, humidity: 40 + index / 2, serialNumber: "private-serial",
                operatingMode: index % 2 ? "on" : "off", alertActive: index === 1,
                position: { latitude: 42, longitude: 30 }, tags: ["sensitive-tag", "other-tag"],
                mixed: index % 2 ? "private-mixed-value" : 10,
            } };
        }
    } }]);
}

function properties(model: JsonObject): Record<string, JsonObject> {
    return model.properties as Record<string, JsonObject>;
}

suite("WoT reviewed profile conversion", () => {
    test("the seeded multi-device fixture produces three valid models with duplicated shared fields", async () => {
        const { generateSyntheticMessages }: { generateSyntheticMessages(): Iterable<unknown> } =
            require(path.resolve(__dirname, "../../../scripts/generate-wot-telemetry-fixture.js"));
        const profile = await profileTelemetry([{ name: "synthetic.jsonl", async *records() { yield* generateSyntheticMessages(); } }]);
        const results = profile.groups.map((group, index) => convertProfileGroup(group, `urn:example:device-type-${index}`, validateModel));
        assert.strictEqual(results.length, 3);
        for (const result of results) {
            assert.deepStrictEqual(validateModel(result.model), []);
            assert.deepStrictEqual(checkAiOutput(result.model, result, validateModel).issues, []);
            assert.ok(properties(result.model).firmwareVersion);
            assert.ok(!result.model.links);
        }
    });

    test("builds a self-contained baseline with nested types, read-only properties and event data", async () => {
        const profile = await fixture();
        const group = profile.groups[0];
        const mode = group.fields.find((field) => field.path === "/operatingMode");
        mode.enumConfirmed = true;
        const result = convertProfileGroup(group, "urn:example:reviewed-sensor", validateModel);
        assert.deepStrictEqual(validateModel(result.model), []);
        const props = properties(result.model);
        assert.strictEqual(props.temperature.readOnly, true);
        assert.strictEqual(props.temperature.observable, true);
        assert.strictEqual(props.temperature.minimum, undefined);
        assert.strictEqual(props.temperature.maximum, undefined);
        assert.strictEqual(props.operatingMode.readOnly, true);
        assert.deepStrictEqual(props.operatingMode.enum, ["off", "on"]);
        assert.strictEqual((props.tags.items as JsonObject).type, "string");
        assert.strictEqual(((props.position.properties as JsonObject).latitude as JsonObject).type, "integer");
        assert.ok(Array.isArray(props.mixed.oneOf));
        assert.strictEqual(((result.model.events as JsonObject).alertActive as JsonObject).data &&
            (((result.model.events as JsonObject).alertActive as JsonObject).data as JsonObject).type, "boolean");
        assert.ok(!JSON.stringify(result.model).includes("$ref"));
        assert.ok(!JSON.stringify(result.model).includes("links"));
        assert.deepStrictEqual(checkAiOutput(result.model, result, validateModel).issues, []);
        const prompt = buildPrompt(result);
        for (const secret of ["private-device-identity", "/private-subscription-hub", "private-serial",
            "sensitive-header-value", "sensitive-tag", "private-mixed-value", "private-name.jsonl"]) {
            assert.ok(!prompt.includes(secret), `Prompt must not include ${secret}`);
        }
        assert.ok(prompt.includes("confirmedEnum"));
        assert.ok(prompt.includes("observedRange"));
    });

    test("preserves excluded nested fields and container reconstruction, and rejects invalid enums and names", async () => {
        const profile = await fixture();
        const group = profile.groups[0];
        group.fields.find((field) => field.path === "/position/longitude").include = false;
        group.fields.find((field) => field.path === "/position").include = false;
        let result = convertProfileGroup(group, "urn:example:sensor", validateModel);
        assert.ok((properties(result.model).position.properties as JsonObject).latitude);
        assert.ok(!(properties(result.model).position.properties as JsonObject).longitude);
        group.fields.find((field) => field.path === "/temperature").enumConfirmed = true;
        assert.throws(() => convertProfileGroup(group, "urn:example:sensor", validateModel), /confirmed enum/);
        group.fields.forEach((field) => { field.include = false; });
        result = convertProfileGroup(group, "urn:example:sensor", validateModel);
        assert.strictEqual(result, undefined);
        assert.throws(() => profileModelStem(".."), /filename/);
        assert.throws(() => profileModelStem("CON"), /filename/);
        assert.strictEqual(profileModelStem("My device/type"), "My-device-type");
    });

    test("enforces reviewed types, readonly/observable, confirmed enums, and independently verified bounds", async () => {
        const group = (await fixture()).groups[0];
        group.fields.find((field) => field.path === "/operatingMode").enumConfirmed = true;
        const conversion = convertProfileGroup(group, "urn:example:sensor", validateModel);
        const bad = JSON.parse(JSON.stringify(conversion.model));
        bad.properties.temperature.minimum = 20;
        bad.properties.temperature.readOnly = false;
        bad.properties.temperature.observable = false;
        bad.properties.temperature.enum = [20, 21];
        delete bad.properties.operatingMode.enum;
        bad.properties.unreviewedField = { type: "string" };
        const issues = checkAiOutput(bad, conversion, validateModel).issues;
        for (const suffix of ["/minimum", "/readOnly", "/observable", "/enum"]) {
            assert.ok(issues.some((issue) => issue.pointer.endsWith(suffix)));
        }
        assert.ok(issues.some((issue) => issue.pointer.endsWith("/unreviewedField")));
        const physical = JSON.parse(JSON.stringify(conversion.model));
        Object.assign(physical.properties.temperature, { minimum: -273.15, unit: "celsius", description: "Absolute zero in Celsius." });
        Object.assign(physical.properties.humidity, { minimum: 0, maximum: 100, unit: "%", description: "Relative humidity percentage." });
        assert.deepStrictEqual(checkAiOutput(physical, conversion, validateModel).issues, []);
    });

    test("allows independently justified bounds even if an observed extremum happens to match", async () => {
        const group = (await fixture()).groups[0];
        group.fields.find((field) => field.path === "/humidity").numeric.minimum = 0;
        const conversion = convertProfileGroup(group, "urn:example:sensor", validateModel);
        const model = JSON.parse(JSON.stringify(conversion.model));
        Object.assign(model.properties.humidity, { minimum: 0, maximum: 100, unit: "%", description: "Relative humidity percentage domain." });
        assert.deepStrictEqual(checkAiOutput(model, conversion, validateModel).issues, []);
    });

    test("nested event decisions become independent event affordances without duplicating them in properties", async () => {
        const profile = await profileTelemetry([{ name: "test.jsonl", async *records() {
            yield { device: { alert: true, temperature: 23 } };
        } }]);
        const group = profile.groups[0];
        group.fields.find((field) => field.path === "/device/alert").category = "event";
        const conversion = convertProfileGroup(group, "urn:example:sensor", validateModel);
        assert.ok((conversion.model.events as JsonObject)["device.alert"]);
        const children = properties(conversion.model).device.properties as JsonObject;
        assert.ok(children.temperature);
        assert.ok(!children.alert);
        assert.deepStrictEqual(checkAiOutput(conversion.model, conversion, validateModel).issues, []);
    });

    test("repairs profile-specific failures and preserves self-contained fields after retry exhaustion", async () => {
        const conversion = convertProfileGroup((await fixture()).groups[0], "urn:example:sensor", validateModel);
        let requests = 0;
        const repaired = await enrichModel(conversion, validateModel, { request: async () => {
            requests++;
            const model = JSON.parse(JSON.stringify(conversion.model));
            if (requests === 1) { model.properties.temperature.readOnly = false; }
            return JSON.stringify(model);
        } }, { isCancellationRequested: false });
        assert.strictEqual(repaired.attempts, 2);
        assert.deepStrictEqual(repaired.issues, []);
        const failed = await enrichModel(conversion, validateModel, { request: async () => {
            const model = JSON.parse(JSON.stringify(conversion.model));
            model.properties.temperature.minimum = 20;
            return JSON.stringify(model);
        } }, { isCancellationRequested: false });
        assert.strictEqual(failed.attempts, 3);
        assert.ok(failed.issues.some((issue) => issue.pointer.endsWith("/minimum")));
        assert.strictEqual(failed.model.id, conversion.model.id);
    });
});

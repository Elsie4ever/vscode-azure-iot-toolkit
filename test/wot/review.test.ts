// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { profileTelemetry } from "../../src/wot/core/profile/profile";
import { groupMembers, regroupProfile, restoreReview } from "../../src/wot/core/profile/review";

async function fixture() {
    return profileTelemetry([{ name: "test.jsonl", async *records() {
        yield { headers: { cloudEvents_subject: "a" }, payload: { temperature: 20, state: "on" } };
        yield { headers: { cloudEvents_subject: "b" }, payload: { temperature: 22, state: "off" } };
        yield { headers: { cloudEvents_subject: "c" }, payload: { humidity: 45 } };
    } }]);
}

suite("WoT review decisions", () => {
    test("merges, splits and moves devices with updated presence and observed ranges", async () => {
        const profile = await fixture();
        const merged = regroupProfile(profile, [{ name: "combined", members: ["device:a", "device:b", "device:c"] }]);
        assert.strictEqual(merged.groups[0].messages, 3);
        const temperature = merged.groups[0].fields.find((field) => field.path === "/temperature");
        assert.strictEqual(temperature.messagePresence, 2 / 3);
        assert.strictEqual(temperature.devicePresence, 2 / 3);
        assert.strictEqual(temperature.numeric.minimum, 20);
        assert.strictEqual(temperature.numeric.maximum, 22);
        assert.strictEqual(temperature.constant, false);
        const split = regroupProfile(merged, [
            { name: "one", members: ["device:a"] }, { name: "two", members: ["device:b", "device:c"] },
        ]);
        assert.deepStrictEqual(groupMembers(split.groups[0]), ["device:a"]);
        assert.strictEqual(split.groups[0].fields.find((field) => field.path === "/temperature").messagePresence, 1);
        assert.throws(() => regroupProfile(profile, [{ name: "bad", members: ["device:a"] }]), /Every observed device/);
        assert.throws(() => regroupProfile(profile, [{ name: "bad", members: ["device:a", "device:a"] }]), /exactly one/);
        assert.throws(() => regroupProfile(profile, [{ name: "", members: [] }]), /unique non-empty/);
    });

    test("re-profiling preserves renamed groups and explicit decisions for surviving fields", async () => {
        const previous = await fixture();
        previous.groups[0].name = "Reviewed type";
        const temperature = previous.groups[0].fields.find((field) => field.path === "/temperature");
        temperature.include = false;
        temperature.category = "metadata";
        temperature.notes = "Do not model this.";
        const restored = restoreReview(await fixture(), previous);
        assert.strictEqual(restored.groups[0].name, "Reviewed type");
        const field = restored.groups[0].fields.find((item) => item.path === "/temperature");
        assert.strictEqual(field.include, false);
        assert.strictEqual(field.category, "metadata");
        assert.strictEqual(field.notes, "Do not model this.");
    });

    test("changed enum candidates require fresh confirmation after re-profiling", async () => {
        async function sample(other: string) {
            return profileTelemetry([{ name: "test.jsonl", async *records() {
                for (let index = 0; index < 40; index++) { yield { mode: index % 2 ? "on" : other }; }
            } }]);
        }
        const previous = await sample("off");
        previous.groups[0].fields[0].enumConfirmed = true;
        const restored = restoreReview(await sample("standby"), previous);
        assert.strictEqual(restored.groups[0].fields[0].enumConfirmed, false);
        assert.ok(restored.warnings.some((warning) => warning.includes("previously confirmed enum")));
    });
});

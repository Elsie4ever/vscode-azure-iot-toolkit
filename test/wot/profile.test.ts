// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { readFileSync } from "fs";
import * as path from "path";
import { GenerationCancelled } from "../../src/wot/core/output";
import { jaccard, suggestGroups } from "../../src/wot/core/profile/grouping";
import { FieldProfile, TelemetryProfile } from "../../src/wot/core/profile/model";
import { profileTelemetry } from "../../src/wot/core/profile/profile";
import { createProfileCodec } from "../../src/wot/core/profile/serialization";
import { fileTelemetrySource, TelemetrySource } from "../../src/wot/core/telemetry/source";
import { textSource } from "./telemetry.test";

const root = path.resolve(__dirname, "../../..");
const codec = createProfileCodec(JSON.parse(readFileSync(path.join(root, "resources", "wot", "telemetry-profile.schema.json"), "utf8")));
const fixture = path.join(root, "test", "wot", "fixtures", "counter-telemetry.json");
const { generateSyntheticMessages }: { generateSyntheticMessages(seed?: number, messagesPerDevice?: number): Iterable<unknown> } =
    require(path.join(root, "scripts", "generate-wot-telemetry-fixture.js"));

function field(profile: { fields: FieldProfile[] }, fieldPath: string, source = "payload"): FieldProfile {
    const result = profile.fields.find((item) => item.path === fieldPath && item.source === source);
    assert.ok(result, `Missing profile field ${source}:${fieldPath}`);
    return result;
}

function recordsSource(records: Iterable<unknown>): TelemetrySource {
    return { name: "synthetic.jsonl", async *records() { yield* records; } };
}

function envelope(device: string, payload: unknown, time?: string): unknown {
    return { headers: { cloudEvents_subject: device, ...(time ? { cloudEvents_time: time } : {}) }, payload };
}

suite("WoT telemetry profiling", () => {
    test("profiles the sanitized seven-message export with counter metadata and no selected device data", async () => {
        const profile = await profileTelemetry([fileTelemetrySource(fixture)]);
        assert.strictEqual(profile.source.messagesRead, 7);
        assert.strictEqual(profile.source.messagesAccepted, 7);
        assert.strictEqual(profile.source.deviceCount, 1);
        assert.strictEqual(profile.source.truncated, false);
        assert.strictEqual(profile.groups.length, 1);
        assert.strictEqual(profile.fields.length, 3);
        const counter = field(profile, "/msg_id");
        assert.deepStrictEqual(counter.types, { integer: 7 });
        assert.deepStrictEqual(counter.numeric, { count: 7, minimum: 1, maximum: 7, integerOnly: true, monotonicDevices: 1, sequenceDevices: 1 });
        assert.strictEqual(counter.include, false);
        assert.strictEqual(counter.suggestedCategory, "metadata");
        assert.strictEqual(counter.messagePresence, 1);
        assert.strictEqual(counter.devicePresence, 1);
        for (const name of ["cloudEvents_test", "cloudEvents_test2"]) {
            const property = field(profile, "/" + name, "applicationProperty");
            assert.strictEqual(property.constant, true);
            assert.strictEqual(property.include, false);
            assert.deepStrictEqual(property.types, { integer: 7 });
            assert.deepStrictEqual(property.topValues, [{ value: "123321", count: 7 }]);
        }
        assert.ok(profile.warnings.some((warning) => warning.includes("no device data fields")));
        assert.deepStrictEqual(profile.source.timeRange, { start: "2026-11-10T22:18:27.485Z", end: "2026-11-10T22:18:51.051Z" });
        assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
        assert.ok(!codec.serialize(profile).includes("/SUBSCRIPTIONS/"));
    });

    test("seeded 2162-record fixture yields three device types, local statistics and shared field candidates", async () => {
        const profile = await profileTelemetry([recordsSource(generateSyntheticMessages())]);
        assert.strictEqual(profile.source.messagesRead, 2162);
        assert.strictEqual(profile.source.messagesAccepted, 2160);
        assert.strictEqual(profile.source.filteredMessages, 1);
        assert.strictEqual(profile.source.invalidPayloads, 1);
        assert.strictEqual(profile.source.deviceCount, 9);
        assert.strictEqual(profile.groups.length, 3);
        assert.ok(profile.groups.every((group) => group.deviceIds.length === 3 && group.messages === 720));
        for (const type of ["air", "motion", "maintenance"]) {
            assert.ok(profile.groups.some((group) => group.deviceIds.every((device) => device.startsWith(`example-${type}-`))));
        }
        assert.ok(profile.sharedFields.includes("payload:/firmwareVersion"));
        assert.strictEqual(field(profile, "/temperature").suggestedCategory, "measurement");
        assert.ok(field(profile, "/humidity").messagePresence < field(profile, "/temperature").messagePresence);
        assert.strictEqual(field(profile, "/humidity").devicePresence, 1 / 3);
        assert.strictEqual(field(profile, "/msg_id").numeric.sequenceDevices, 9);
        assert.strictEqual(field(profile, "/alertActive").suggestedCategory, "event");
        assert.strictEqual(field(profile, "/operatingMode").suggestedCategory, "state");
        assert.strictEqual(field(profile, "/operatingMode").enumCandidate, true);
        assert.strictEqual(field(profile, "/operatingMode").enumConfirmed, false);
        assert.strictEqual(field(profile, "/mixedValue").mixedTypes, true);
        assert.strictEqual(field(profile, "/maintenanceSchedule/lastServiceDate").format, "date");
        assert.strictEqual(field(profile, "/lastCalibrated").format, "date-time");
        assert.strictEqual(field(profile, "/firmwareVersion").constant, true);
        assert.strictEqual(field(profile, "/serialNumber").suggestedCategory, "identity");
        assert.deepStrictEqual(field(profile, "/tags/0").types, { string: 1440 });
        assert.strictEqual(field(profile, "/tags/0").messagePresence, 1 / 3);
        assert.ok(!JSON.stringify(profile.fields).includes('"setting"'));
        assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
        assert.ok(!codec.serialize(profile).includes("/synthetic/example-hub"));
    });

    test("generator output is reproducible and seed-sensitive", () => {
        assert.deepStrictEqual([...generateSyntheticMessages(42, 2)], [...generateSyntheticMessages(42, 2)]);
        assert.notDeepStrictEqual([...generateSyntheticMessages(42, 2)], [...generateSyntheticMessages(43, 2)]);
    });

    test("streams bare payloads into a single unknown-device group and aggregates array items", async () => {
        const profile = await profileTelemetry([textSource(JSON.stringify([
            { values: [1, 2], nested: { "a/b": true } }, { values: [3] }, { values: [] }, null, "invalid", [],
        ]))]);
        assert.strictEqual(profile.source.messagesAccepted, 3);
        assert.strictEqual(profile.source.invalidPayloads, 3);
        assert.strictEqual(profile.source.deviceCount, 0);
        assert.strictEqual(profile.source.unidentifiedMessages, 3);
        assert.strictEqual(profile.groups.length, 1);
        assert.strictEqual(profile.groups[0].includesUnidentified, true);
        assert.deepStrictEqual(field(profile, "/values/0").types, { integer: 3 });
        assert.strictEqual(field(profile, "/values/0").messagePresence, 2 / 3);
        assert.strictEqual(field(profile, "/nested/a~1b").trueRatio, 1);
        assert.strictEqual(field(profile, "/values/0").numeric.monotonicDevices, 0);
    });

    test("bounds cardinality and string retention without pretending lower bounds are exact or inferring enums", async () => {
        const profile = await profileTelemetry([recordsSource(Array.from({ length: 100 }, (_, index) =>
            envelope("device", { unique: `value-${index}`, long: "x".repeat(300), mode: index % 2 ? "on" : "off" })))], { distinctLimit: 4 });
        assert.strictEqual(field(profile, "/unique").distinctCount, 5);
        assert.strictEqual(field(profile, "/unique").distinctCountCapped, true);
        assert.strictEqual(field(profile, "/unique").enumCandidate, false);
        assert.ok(field(profile, "/unique").topValues.length <= 4);
        assert.strictEqual(field(profile, "/long").valuesTruncated, true);
        assert.deepStrictEqual(field(profile, "/long").topValues, []);
        assert.strictEqual(field(profile, "/long").constant, false);
        assert.strictEqual(field(profile, "/mode").enumCandidate, true);
        assert.ok(profile.warnings.some((warning) => warning.includes("lower bounds")));
        assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
    });

    test("reports truncation at the global record limit, closes sources, and does not read later files", async () => {
        let consumed = 0;
        let closed = false;
        let secondRead = false;
        const source: TelemetrySource = { name: "first.jsonl", async *records() {
            try {
                for (let index = 0; index < 1000; index++) {
                    consumed++;
                    yield { value: index };
                }
            } finally {
                closed = true;
            }
        } };
        const second: TelemetrySource = { name: "second.jsonl", async *records() { secondRead = true; yield {}; } };
        const profile = await profileTelemetry([source, second], { maxMessages: 3 });
        assert.strictEqual(consumed, 4, "One record of lookahead determines truncation.");
        assert.strictEqual(closed, true);
        assert.strictEqual(secondRead, false);
        assert.strictEqual(profile.source.messagesRead, 3);
        assert.strictEqual(profile.source.truncated, true);
        const exact = await profileTelemetry([recordsSource([{}, {}, {}])], { maxMessages: 3 });
        assert.strictEqual(exact.source.truncated, false);
    });

    test("filters types configurably, reports non-object payloads and invalid times", async () => {
        const records = [
            { headers: { cloudEvents_type: "Other", cloudEvents_subject: "device" }, payload: { x: 1 } },
            envelope("device", { x: 2 }, "not-a-time"), envelope("device", "bad"),
        ];
        const filtered = await profileTelemetry([recordsSource(records)]);
        assert.strictEqual(filtered.source.filteredMessages, 1);
        assert.strictEqual(filtered.source.invalidTimes, 1);
        assert.strictEqual(filtered.source.invalidPayloads, 1);
        const all = await profileTelemetry([recordsSource(records)], { envelopeMapping: { acceptedMessageTypes: [] } });
        assert.strictEqual(all.source.filteredMessages, 0);
        assert.strictEqual(all.source.messagesAccepted, 2);
        const empty = await profileTelemetry([recordsSource([records[0]])]);
        assert.strictEqual(empty.groups.length, 0);
        assert.ok(empty.warnings.some((warning) => warning.includes("No JSON object")));
    });

    test("detects formats, preserves numeric-looking IDs as string headers when ambiguous", async () => {
        const profile = await profileTelemetry([recordsSource([{ headers: {
            cloudEvents_subject: "device", leadingZero: "001", largeId: "999999999999999999999", fraction: "1.25", bool: "true",
        }, payload: {
            date: "2026-02-28", invalidDate: "2026-02-30", datetime: "2026-01-01T00:00:00Z",
            uuid: "bb64d022-a3ce-42b1-88c3-67a508d5cb21", uri: "https://example.com/sensor",
        } }])]);
        assert.strictEqual(field(profile, "/date").format, "date");
        assert.strictEqual(field(profile, "/invalidDate").format, undefined);
        assert.strictEqual(field(profile, "/datetime").format, "date-time");
        assert.strictEqual(field(profile, "/uuid").format, "uuid");
        assert.strictEqual(field(profile, "/uri").format, "uri");
        assert.deepStrictEqual(field(profile, "/leadingZero", "applicationProperty").types, { string: 1 });
        assert.deepStrictEqual(field(profile, "/largeId", "applicationProperty").types, { string: 1 });
        assert.deepStrictEqual(field(profile, "/fraction", "applicationProperty").types, { number: 1 });
        assert.deepStrictEqual(field(profile, "/bool", "applicationProperty").types, { boolean: 1 });
    });

    test("does not mistake rising measurements for metadata, or reset/out-of-order streams for monotonic counters", async () => {
        const profile = await profileTelemetry([recordsSource([
            envelope("a", { sequence: 1, temperature: 1 }, "2026-01-01T00:00:02Z"),
            envelope("a", { sequence: 2, temperature: 2 }, "2026-01-01T00:00:01Z"),
            envelope("a", { sequence: 3, temperature: 3 }, "2026-01-01T00:00:03Z"),
            envelope("b", { sequence: 1, temperature: 1 }), envelope("b", { sequence: 2, temperature: 2 }),
            envelope("b", { sequence: 1, temperature: 3 }),
        ])]);
        assert.strictEqual(field(profile, "/sequence").numeric.monotonicDevices, 0);
        assert.strictEqual(field(profile, "/temperature").suggestedCategory, "measurement");
    });

    test("cancels cooperatively and rejects invalid settings, resource excess and non-finite numeric data", async () => {
        await assert.rejects(profileTelemetry([recordsSource([{}])], {}, { isCancellationRequested: true }), GenerationCancelled);
        const token = { isCancellationRequested: false };
        await assert.rejects(profileTelemetry([recordsSource(Array.from({ length: 1000 }, (_, value) => ({ value })))],
            {}, token, () => { token.isCancellationRequested = true; }), GenerationCancelled);
        const shortToken = { isCancellationRequested: false };
        await assert.rejects(profileTelemetry([recordsSource([{}])], {}, shortToken,
            () => { shortToken.isCancellationRequested = true; }), GenerationCancelled);
        for (const options of [{ maxMessages: 0 }, { distinctLimit: -1 }, { groupSimilarityThreshold: 2 }]) {
            await assert.rejects(profileTelemetry([], options), /limit|threshold/i);
        }
        await assert.rejects(profileTelemetry([recordsSource([envelope("a", {}), envelope("b", {})])], { maxDevices: 1 }), /device-stream limit/);
        await assert.rejects(profileTelemetry([recordsSource([{ a: 1, b: 2 }])], { maxFields: 1 }), /distinct-field limit/);
        await assert.rejects(profileTelemetry([recordsSource([{ a: 1, b: 2 }])], { maxFieldDevicePairs: 1 }), /field\/device-pair limit/);
        await assert.rejects(profileTelemetry([recordsSource([{ a: { b: 1 } }])], { maxDepth: 1 }), /nesting-depth limit/);
        await assert.rejects(profileTelemetry([recordsSource([{ x: Infinity }])]), /non-finite/);
    });
});

suite("WoT grouping and profile serialization", () => {
    test("complete-link grouping cannot join dissimilar endpoints through a chain", () => {
        const devices = [
            { key: "a", identified: true, fields: new Set(["x", "y"]) },
            { key: "b", identified: true, fields: new Set(["x", "y", "z"]) },
            { key: "c", identified: true, fields: new Set(["y", "z"]) },
        ];
        assert.deepStrictEqual(suggestGroups(devices, 0.6), [["a", "b"], ["c"]]);
        assert.deepStrictEqual(suggestGroups(devices.slice().reverse(), 0.6), [["a", "b"], ["c"]]);
    });

    test("capped group top-value counts are explicitly conservative", async () => {
        const profile = await profileTelemetry([recordsSource([
            envelope("a", { value: "x" }), envelope("b", { value: "y" }), envelope("b", { value: "x" }),
        ])], { distinctLimit: 1 });
        assert.deepStrictEqual(field(profile.groups[0], "/value").topValues, [{ value: "x", count: 1 }]);
        assert.ok(profile.warnings.some((warning) => warning.includes("group counts may also be lower bounds")));
        assert.strictEqual(field(profile.groups[0], "/value").enumCandidate, false);
    });

    test("preserves prototype-like names, numeric unions and escaped pointers", async () => {
        const profile = await profileTelemetry([textSource(
            '[{"__proto__":1,"constructor":true,"~name/key":2},{"__proto__":1.5,"constructor":false,"~name/key":"different"}]')]);
        assert.strictEqual(field(profile, "/__proto__").mixedTypes, false);
        assert.deepStrictEqual(field(profile, "/__proto__").types, { integer: 1, number: 1 });
        assert.strictEqual(field(profile, "/~0name~1key").mixedTypes, true);
        assert.strictEqual(field(profile, "/constructor").trueRatio, 0.5);
        assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
    });

    test("uses configurable Jaccard similarity, never merging unknown-device data into known devices", () => {
        const devices = [
            { key: "a", identified: true, fields: new Set(["x", "y", "z"]) },
            { key: "b", identified: true, fields: new Set(["x", "y", "z", "w"]) },
            { key: "unknown", identified: false, fields: new Set(["x", "y", "z"]) },
        ];
        assert.strictEqual(jaccard(devices[0].fields, devices[1].fields), 0.75);
        assert.strictEqual(suggestGroups(devices, 0.8).length, 3);
        assert.strictEqual(suggestGroups(devices, 0.7).length, 2);
        assert.strictEqual(jaccard(new Set(), new Set()), 1);
        assert.throws(() => suggestGroups(devices, 0.8, 1), /distinct device field-set limit/);
    });

    test("merges optional-field variants with correct group-level presence and bounded cardinality", async () => {
        const profile = await profileTelemetry([recordsSource([
            envelope("a", { w: 1, x: 1, y: 1, z: 1 }),
            envelope("b", { w: 2, x: 2, y: 2, z: 2, optional: 3 }),
        ])]);
        assert.strictEqual(profile.groups.length, 1);
        assert.strictEqual(field(profile.groups[0], "/optional").messagePresence, 0.5);
        assert.strictEqual(field(profile.groups[0], "/optional").devicePresence, 0.5);
    });

    test("round-trips explicit review decisions and rejects unsupported versions and malformed profiles", async () => {
        const profile = await profileTelemetry([fileTelemetrySource(fixture)]);
        profile.groups[0].fields[0].include = true;
        profile.groups[0].fields[0].category = "state";
        profile.groups[0].fields[0].notes = "Reviewed locally.";
        assert.deepStrictEqual(codec.parse(codec.serialize(profile)), profile);
        assert.throws(() => codec.parse('{"secret":"customer-value",}'), (error: Error) => !error.message.includes("customer-value"));
        assert.throws(() => codec.parse(JSON.stringify({ ...profile, version: 2 })), /\/version/);
        assert.throws(() => codec.parse("{}"), /Invalid telemetry profile/);
        const wrong: TelemetryProfile = JSON.parse(JSON.stringify(profile));
        wrong.groups[0].fields[0].messagePresence = 1.5;
        assert.throws(() => codec.serialize(wrong), /messagePresence/);
    });
});

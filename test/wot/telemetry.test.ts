// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { mkdtemp, rmdir, unlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import * as path from "path";
import { GenerationCancelled } from "../../src/wot/core/output";
import { defaultEnvelopeMapping, normalizeMessage } from "../../src/wot/core/telemetry/normalize";
import { fileTelemetrySource, readSampleRecords, SampleFormat, TelemetrySource } from "../../src/wot/core/telemetry/source";

const active = { isCancellationRequested: false };

export async function* textChunks(text: string, size = 17): AsyncIterable<string> {
    for (let index = 0; index < text.length; index += size) {
        yield text.slice(index, index + size);
    }
}

export function textSource(text: string, format: SampleFormat = "auto"): TelemetrySource {
    return { name: "sample.json", records: (token) => readSampleRecords(textChunks(text), token, format) };
}

export async function collect(records: AsyncIterable<unknown>): Promise<unknown[]> {
    const result: unknown[] = [];
    for await (const record of records) {
        result.push(record);
    }
    return result;
}

suite("WoT streaming telemetry readers", () => {
    test("reads envelopes, nested arrays, escaped strings and JSON primitives across one-character chunks", async () => {
        const messages = [{ headers: {}, payload: { name: 'a\\"},]', nested: [{ x: 2 }], label: "温度" } }, 23, null, false];
        assert.deepStrictEqual(await collect(readSampleRecords(textChunks("\uFEFF " + JSON.stringify(messages), 1), active)), messages);
    });

    test("reads JSON Lines of envelopes and bare payloads, with CRLF and blank lines", async () => {
        const expected = [{ temperature: 23 }, { headers: {}, payload: { value: 4 } }, ["non-object"], true];
        const text = expected.map((record) => JSON.stringify(record)).join("\r\n\r\n");
        assert.deepStrictEqual(await collect(readSampleRecords(textChunks(text, 1), active)), expected);
        assert.deepStrictEqual(await collect(readSampleRecords(textChunks("[1]\n[2]\n"), active, "jsonl")), [[1], [2]]);
    });

    test("rejects malformed, trailing and oversized input without exposing customer values", async () => {
        for (const text of ['[{"secret":"customer-value",}]', '[{},]', '[,{}]', '[{}', '[] {}', '{"secret":"customer-value",}']) {
            await assert.rejects(collect(readSampleRecords(textChunks(text, 1), active)), (error: Error) =>
                error.message.includes("telemetry") && !error.message.includes("customer-value"));
        }
        await assert.rejects(collect(readSampleRecords(textChunks('[{"large":"1234567890"}]', 1), active, "auto", 8)), /size limit/);
        await assert.rejects(collect(readSampleRecords(textChunks(""), active)), /empty/);
        assert.deepStrictEqual(await collect(readSampleRecords(textChunks("[]"), active)), []);
        await assert.rejects(collect(readSampleRecords(textChunks("{}"), active, "json")), /must be an array/);
    });

    test("reads CSV exports with BOM, quoted JSON, escaped quotes, embedded line breaks and CRLF across one-character chunks", async () => {
        const data = { entity_id: "a", payload: { value: { note: 'say "hi"', lines: "one\ntwo" } } };
        const quote = (value: string) => '"' + value.replace(/"/g, '""') + '"';
        const text = "\uFEFF" + ["data,headers,plain,empty", [JSON.stringify(data), "[1,2]", "text, with comma", ""].map(quote).join(","), "",
            ['{"entity_id":"b"}', "{}", "x", ""].map(quote).join(",")].join("\r\n") + "\r\n";
        for (const size of [1, 7, 64]) {
            assert.deepStrictEqual(JSON.parse(JSON.stringify(await collect(readSampleRecords(textChunks(text, size), active, "csv")))), [
                { data, headers: [1, 2], plain: "text, with comma", empty: "" },
                { data: { entity_id: "b" }, headers: {}, plain: "x", empty: "" },
            ]);
        }
        assert.deepStrictEqual(JSON.parse(JSON.stringify(await collect(readSampleRecords(textChunks('a,b\n1,"2"'), active, "csv")))), [{ a: "1", b: "2" }]);
        assert.deepStrictEqual(await collect(readSampleRecords(textChunks("a,b\n"), active, "csv")), []);
    });

    test("rejects malformed CSV and summary tables without exposing customer values", async () => {
        const cases: [string, RegExp][] = [
            ['data\n"{""secret"":""customer-value"",}"', /Invalid JSON in CSV column "data" at record 1/],
            ["a,b\n1,2,3", /record 1 has 3 columns; the header has 2/],
            ['a\n"customer-value', /Incomplete quoted CSV cell/],
            ['a\n"customer-value"x', /Invalid quoted CSV cell/],
            ["a,a\n1,2", /name every column exactly once/],
            ["Source,Path,ObservedType,IntegerOnly\nmeasurement,temperature,number,false", /Import Device Data Summary/],
            ["EventKind,Observations,Entities\nmeasurement,1,1", /Import Device Data Summary/],
            ["", /empty/],
        ];
        for (const [text, expected] of cases) {
            await assert.rejects(collect(readSampleRecords(textChunks(text, 1), active, "csv")), (error: Error) =>
                expected.test(error.message) && !error.message.includes("customer-value"));
        }
        await assert.rejects(collect(readSampleRecords(textChunks('a\n"1234567890"', 1), active, "csv", 8)), /size limit/);
    });

    test("file sources choose CSV by extension", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "wot-csv-"));
        const file = path.join(directory, "export.CSV");
        try {
            await writeFile(file, '\uFEFF"data"\r\n"{""entity_id"":""a""}"\r\n');
            assert.deepStrictEqual(JSON.parse(JSON.stringify(await collect(fileTelemetrySource(file).records(active)))), [{ data: { entity_id: "a" } }]);
        } finally {
            await unlink(file);
            await rmdir(directory);
        }
    });

    test("honors cancellation and closes an underlying stream on early exit", async () => {
        let closed = false;
        async function* chunks(): AsyncIterable<string> {
            try {
                yield '[{"x":1},';
                yield '{"x":2}]';
            } finally {
                closed = true;
            }
        }
        for await (const record of readSampleRecords(chunks(), active)) {
            assert.deepStrictEqual(record, { x: 1 });
            break;
        }
        assert.ok(closed);
        await assert.rejects(collect(readSampleRecords(textChunks("[{}]"), { isCancellationRequested: true })), GenerationCancelled);
    });

    test("file sources close after early exit and surface I/O failures", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "wot-stream-test-"));
        const input = path.join(directory, "owned-sample.json");
        try {
            await writeFile(input, JSON.stringify(Array.from({ length: 10000 }, (_, value) => ({ value }))));
            for await (const record of fileTelemetrySource(input).records(active)) {
                assert.deepStrictEqual(record, { value: 0 });
                break;
            }
        } finally {
            await unlink(input);
            await rmdir(directory);
        }
        await assert.rejects(collect(fileTelemetrySource(input).records(active)), { code: "ENOENT" });
    });
});

suite("WoT envelope mapping", () => {
    test("separates all reserved CloudEvents headers from application properties", () => {
        const normalized = normalizeMessage({
            headers: {
                cloudEvents_subject: "example-device", cloudEvents_type: "Telemetry", cloudEvents_time: "2026-01-01T00:00:00Z",
                cloudEvents_source: "/synthetic/example-hub", cloudEvents_id: "example-id", cloudEvents_specversion: "1.0",
                cloudEvents_iothubconauthmethod: "example-auth", cloudEvents_iothubconauthgenid: "1",
                cloudEvents_datacontenttype: "application/json", cloudEvents_dataschema: "urn:example:schema",
                cloudEvents_test: "123321", cloudEvents_test2: "123321",
            },
            payload: { msg_id: 1 },
        }, defaultEnvelopeMapping);
        assert.strictEqual(normalized.deviceId, "example-device");
        assert.deepStrictEqual(Object.keys(normalized.applicationProperties), ["cloudEvents_test", "cloudEvents_test2"]);
        assert.deepStrictEqual(normalized.payload, { msg_id: 1 });
    });

    test("supports IoT Hub fallback headers, configurable lookup and case-insensitive reserved names", () => {
        const normalized = normalizeMessage({ headers: {
            "IOTHUB-CONNECTION-DEVICE-ID": "example-device", "iothub-enqueuedtime": "2026-01-01T00:00:00Z",
            "iothub-other-system-value": "reserved", custom: "leading-zero-001",
        }, payload: {} }, defaultEnvelopeMapping);
        assert.strictEqual(normalized.deviceId, "example-device");
        assert.strictEqual(normalized.time, "2026-01-01T00:00:00Z");
        assert.deepStrictEqual({ ...normalized.applicationProperties }, { custom: "leading-zero-001" });
        const custom = normalizeMessage({ headers: { identity: "example-custom-device", type: "Custom", clock: "time" }, payload: {} },
            { ...defaultEnvelopeMapping, deviceIdHeaders: ["identity"], timeHeaders: ["clock"], messageTypeHeaders: ["type"] });
        assert.strictEqual(custom.deviceId, "example-custom-device");
        assert.strictEqual(custom.messageType, "Custom");
        assert.deepStrictEqual(Object.keys(custom.applicationProperties), []);
    });

    test("rejects non-string and ambiguous headers without including header content in errors", () => {
        assert.throws(() => normalizeMessage({ headers: { secret: 23 }, payload: {} }, defaultEnvelopeMapping), /must be strings/);
        assert.throws(() => normalizeMessage({ headers: { secret: "x", SECRET: "y" }, payload: {} }, defaultEnvelopeMapping), /unique ignoring case/);
        assert.throws(() => normalizeMessage({ headers: [], payload: {} }, defaultEnvelopeMapping), /headers must be a JSON object/);
        assert.deepStrictEqual(normalizeMessage({ temperature: 23 }, defaultEnvelopeMapping),
            { applicationProperties: {}, payload: { temperature: 23 } });
    });
});

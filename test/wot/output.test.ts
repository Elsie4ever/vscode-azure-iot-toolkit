// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import { GenerationCancelled, OutputStore, saveModel } from "../../src/wot/core/output";

suite("WoT shared output conflicts", () => {
    test("overwrite, keep both, cancellation and cancellation before writing", async () => {
        for (const answer of ["overwrite", "keepBoth", "cancel"] as const) {
            const writes: { name: string; overwrite: boolean }[] = [];
            const store: OutputStore = {
                exists: async (name) => name === "sensor.tm.json", confirm: async () => answer,
                write: async (name, _text, overwrite) => { writes.push({ name, overwrite }); },
            };
            const name = await saveModel("sensor", "{}", store, { isCancellationRequested: false });
            assert.strictEqual(name, answer === "cancel" ? undefined : answer === "overwrite" ? "sensor.tm.json" : "sensor-2.tm.json");
            assert.strictEqual(writes.length, answer === "cancel" ? 0 : 1);
            if (writes.length) { assert.strictEqual(writes[0].overwrite, answer === "overwrite"); }
        }
        const names: string[] = [];
        await saveModel("sensor", "{}", {
            exists: async (name) => ["sensor.tm.json", "sensor-2.tm.json"].includes(name),
            confirm: async () => "keepBoth", write: async (name) => { names.push(name); },
        }, { isCancellationRequested: false });
        assert.deepStrictEqual(names, ["sensor-3.tm.json"]);
        const token = { isCancellationRequested: false };
        await assert.rejects(saveModel("sensor", "{}", {
            exists: async () => true, confirm: async () => { token.isCancellationRequested = true; return "overwrite"; },
            write: async () => { assert.fail("Cancelled output must not be written."); },
        }, token), GenerationCancelled);
    });
});

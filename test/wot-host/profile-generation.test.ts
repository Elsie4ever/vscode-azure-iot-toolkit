// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { profileTelemetry } from "../../src/wot/core/profile/profile";
import { configurationSection, configuredFolder } from "../../src/wot/vscode/folders";
import { loadValidator } from "../../src/wot/vscode/generation";
import { generateProfile } from "../../src/wot/vscode/profileGeneration";
import { saveProfile } from "../../src/wot/vscode/review";

suite("WoT profile-to-model user workflow", () => {
    test("unavailable, disabled and failed Copilot requests explicitly fall back to valid local baselines", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const output = vscode.window.createOutputChannel("Fallback profile tests");
        const diagnostics = vscode.languages.createDiagnosticCollection("fallback-profile-tests");
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        const created: vscode.Uri[] = [];
        try {
            for (const scenario of ["unavailable", "disabled", "failed"]) {
                const profile = await profileTelemetry([{ name: "sample.json", async *records() { yield { temperature: 23 }; } }]);
                profile.groups[0].name = `profile-fallback-${scenario}`;
                const source = vscode.Uri.joinPath(configuredFolder(workspace, "profilesFolder"), `${scenario}.profile.json`);
                const target = vscode.Uri.joinPath(configuredFolder(workspace, "modelFolder"), `profile-fallback-${scenario}.tm.json`);
                await saveProfile(context, source, profile);
                created.push(source);
                await config.update("ai.enabled", scenario !== "disabled", vscode.ConfigurationTarget.WorkspaceFolder);
                let selected = 0;
                await generateProfile(context, output, diagnostics, source, true, async () => {
                    selected++;
                    return scenario === "unavailable" ? undefined : {
                        request: async () => { throw vscode.LanguageModelError.NotFound("Synthetic request failure."); },
                    };
                });
                created.push(target);
                assert.strictEqual(selected, scenario === "disabled" ? 0 : 1);
                const model = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(target)).toString("utf8"));
                assert.deepStrictEqual((await loadValidator(context))(model), []);
                assert.strictEqual(model.properties.temperature.readOnly, true);
            }
        } finally {
            output.dispose(); diagnostics.dispose();
            await config.update("ai.enabled", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const uri of created) { await vscode.workspace.fs.delete(uri); }
        }
    });

    test("writes multiple self-contained group models with unique IDs, sanitized AI summaries, and opens the first", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const profile = await profileTelemetry([{ name: "sample.jsonl", async *records() {
            yield { headers: { cloudEvents_subject: "private-air-device" }, payload: { temperature: 23, shared: true } };
            yield { headers: { cloudEvents_subject: "private-motion-device" }, payload: { vibration: 2, shared: true } };
        } }]);
        profile.groups.forEach((group, index) => { group.name = `profile-generated-${index}`; });
        const source = vscode.Uri.joinPath(configuredFolder(workspace, "profilesFolder"), "generate-owned.profile.json");
        const output = vscode.window.createOutputChannel("Profile generation tests");
        const diagnostics = vscode.languages.createDiagnosticCollection("profile-generation-tests");
        const created = profile.groups.map((group) => vscode.Uri.joinPath(configuredFolder(workspace, "modelFolder"), group.name + ".tm.json"));
        try {
            await saveProfile(context, source, profile);
            let requests = 0;
            await generateProfile(context, output, diagnostics, source, true, async () => ({ request: async (messages) => {
                requests++;
                const text = messages[0].content;
                assert.ok(!text.includes("private-air-device") && !text.includes("private-motion-device"));
                return text.split("\n\nBASELINE THING MODEL:\n")[1];
            } }));
            assert.strictEqual(requests, 2);
            const ids = new Set<string>();
            for (const uri of created) {
                const model = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
                assert.deepStrictEqual((await loadValidator(context))(model), []);
                assert.ok(model.properties.shared);
                assert.ok(!model.links && !model.definitions);
                ids.add(model.id);
            }
            assert.strictEqual(ids.size, 2);
            assert.strictEqual(vscode.window.activeTextEditor.document.uri.toString(), created[0].toString());
        } finally {
            output.dispose(); diagnostics.dispose();
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const uri of [...created, source]) { await vscode.workspace.fs.delete(uri); }
        }
    });

    test("empty groups never select Copilot or write models", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const profile = await profileTelemetry([{ name: "sample.json", async *records() { yield { msg_id: 1 }; } }]);
        const source = vscode.Uri.joinPath(configuredFolder(workspace, "profilesFolder"), "empty-owned.profile.json");
        const output = vscode.window.createOutputChannel("Empty profile test");
        const diagnostics = vscode.languages.createDiagnosticCollection("empty-profile-test");
        try {
            await saveProfile(context, source, profile);
            await generateProfile(context, output, diagnostics, source, true, async () => { assert.fail("Empty profile must not call Copilot."); });
        } finally {
            output.dispose(); diagnostics.dispose();
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            await vscode.workspace.fs.delete(source);
        }
    });
});

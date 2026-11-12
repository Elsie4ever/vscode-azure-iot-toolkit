// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { openReview, profileSamples, readProfile, saveProfile } from "../../src/wot/vscode/review";
import { SampleEntries } from "../../src/wot/vscode/samples";
import { configurationSection, configuredFolder } from "../../src/wot/vscode/folders";

suite("WoT user review workflow", () => {
    test("profiles a local sample, saves/restores review decisions and opens a CSP-protected panel", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const uri = vscode.Uri.joinPath(workspace.uri, "review-owned.json");
        const destination = vscode.Uri.joinPath(configuredFolder(workspace, "profilesFolder"), "review-owned.profile.json");
        const subscriptions: vscode.Disposable[] = [];
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")), subscriptions };
        try {
            await vscode.workspace.fs.writeFile(uri, Buffer.from('[{"temperature":23},{"temperature":24}]'));
            const profile = await profileSamples(uri);
            profile.groups[0].name = "Reviewed sensor";
            profile.groups[0].fields[0].notes = "Reviewed locally.";
            assert.ok(await saveProfile(context, destination, profile));
            const restored = await readProfile(context, destination);
            assert.strictEqual(restored.groups[0].name, "Reviewed sensor");
            const panel = await openReview(context, destination);
            assert.ok(panel.webview.html.includes("default-src 'none'"));
            assert.ok(!panel.webview.html.includes("Reviewed sensor"), "Profile content must be posted, never interpolated into HTML.");
        } finally {
            subscriptions.forEach((item) => item.dispose());
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            await vscode.workspace.fs.delete(uri);
            await vscode.workspace.fs.delete(destination);
        }
    });

    test("sample prompts remember answers and Don't ask again is scoped to the workspace", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const values = new Map<string, unknown>();
        const state: vscode.Memento = {
            keys: () => [...values.keys()],
            get: <T>(key: string, fallback?: T) => values.has(key) ? values.get(key) as T : fallback,
            update: async (key, value) => { values.set(key, value); },
        };
        let prompts = 0;
        const entries = new SampleEntries({ workspaceState: state }, async () => { prompts++; return "never"; });
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        try {
            const uri = vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "prompt-owned.jsonl");
            await entries.inspect(uri, true);
            await entries.inspect(uri, true);
            assert.strictEqual(prompts, 1);
            assert.strictEqual(vscode.workspace.getConfiguration(configurationSection, workspace.uri).get("promptOnNewSample"), false);
        } finally {
            entries.dispose();
            await config.update("promptOnNewSample", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        }
    });
});

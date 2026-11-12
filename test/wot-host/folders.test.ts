// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as vscode from "vscode";
import { configurationSection, configuredFolder, createWotFolders } from "../../src/wot/vscode/folders";
import { configuredProfileOptions } from "../../src/wot/vscode/profileOptions";

suite("WoT telemetry folders", () => {
    test("reads profiling limits and envelope overrides per workspace root", async function () {
        const roots = vscode.workspace.workspaceFolders;
        if (!roots || roots.length < 2) {
            this.skip();
            return;
        }
        const config = vscode.workspace.getConfiguration(configurationSection, roots[1].uri);
        try {
            await config.update("maxSampleMessages", 123, vscode.ConfigurationTarget.WorkspaceFolder);
            await config.update("groupSimilarityThreshold", 0.75, vscode.ConfigurationTarget.WorkspaceFolder);
            await config.update("envelopeMapping", { deviceIdHeaders: ["custom-device"] }, vscode.ConfigurationTarget.WorkspaceFolder);
            assert.deepStrictEqual(configuredProfileOptions(roots[1].uri), {
                maxMessages: 123, groupSimilarityThreshold: 0.75, envelopeMapping: { deviceIdHeaders: ["custom-device"] },
            });
            assert.deepStrictEqual(configuredProfileOptions(roots[0].uri), {
                maxMessages: 10000, groupSimilarityThreshold: 0.8, envelopeMapping: {},
            });
        } finally {
            for (const name of ["maxSampleMessages", "groupSimilarityThreshold", "envelopeMapping"]) {
                await config.update(name, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            }
        }
    });

    test("creates per-root folders and only updates gitignore with consent", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) {
            this.skip();
            return;
        }
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        await config.update("samplesFolder", "observations/samples", vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("profilesFolder", "observations/profiles", vscode.ConfigurationTarget.WorkspaceFolder);
        const ignore = vscode.Uri.joinPath(workspace.uri, ".gitignore");
        await vscode.workspace.fs.writeFile(ignore, Buffer.from("# existing\r\nkeep.txt\r\n"));
        await createWotFolders(workspace.uri, async () => false);
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(ignore)).toString(), "# existing\r\nkeep.txt\r\n");
        await vscode.workspace.fs.stat(configuredFolder(workspace, "profilesFolder"));
        const readme = vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "README.md");
        assert.ok(Buffer.from(await vscode.workspace.fs.readFile(readme)).toString().includes("JSON Lines"));
        await vscode.workspace.fs.writeFile(readme, Buffer.from("User instructions"));
        await createWotFolders(workspace.uri, async () => true);
        await createWotFolders(workspace.uri, async () => true);
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(ignore)).toString(),
            "# existing\r\nkeep.txt\r\n/observations/samples/\r\n");
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(readme)).toString(), "User instructions");
        await config.update("samplesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("profilesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    });
});

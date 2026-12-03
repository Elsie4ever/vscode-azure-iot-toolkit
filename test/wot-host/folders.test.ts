// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as vscode from "vscode";
import { configurationSection, configuredFolder, createWotFolders } from "../../src/wot/vscode/folders";

suite("WoT telemetry folders", () => {
    test("reads DO summarizing limits per workspace root", async function () {
        const roots = vscode.workspace.workspaceFolders;
        if (!roots || roots.length < 2) {
            this.skip();
            return;
        }
        const config = vscode.workspace.getConfiguration(configurationSection, roots[1].uri);
        try {
            await config.update("maxObservationsPerFile", 123, vscode.ConfigurationTarget.WorkspaceFolder);
            await config.update("relatedShapeThreshold", 0.75, vscode.ConfigurationTarget.WorkspaceFolder);
            const own = vscode.workspace.getConfiguration(configurationSection, roots[1].uri);
            const other = vscode.workspace.getConfiguration(configurationSection, roots[0].uri);
            assert.strictEqual(own.get("maxObservationsPerFile"), 123);
            assert.strictEqual(own.get("relatedShapeThreshold"), 0.75);
            assert.strictEqual(other.get("maxObservationsPerFile"), 100000);
            assert.strictEqual(other.get("maxObservationsPerDevice"), 100);
            assert.strictEqual(other.get("relatedShapeThreshold"), 0.8);
        } finally {
            for (const name of ["maxObservationsPerFile", "relatedShapeThreshold"]) {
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
        await config.update("summariesFolder", "observations/summaries", vscode.ConfigurationTarget.WorkspaceFolder);
        const ignore = vscode.Uri.joinPath(workspace.uri, ".gitignore");
        await vscode.workspace.fs.writeFile(ignore, Buffer.from("# existing\r\nkeep.txt\r\n"));
        await createWotFolders(workspace.uri, async () => false);
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(ignore)).toString(), "# existing\r\nkeep.txt\r\n");
        await vscode.workspace.fs.stat(configuredFolder(workspace, "summariesFolder"));
        const readme = vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "README.md");
        assert.ok(Buffer.from(await vscode.workspace.fs.readFile(readme)).toString().includes("JSON Lines"));
        await vscode.workspace.fs.writeFile(readme, Buffer.from("User instructions"));
        await createWotFolders(workspace.uri, async () => true);
        await createWotFolders(workspace.uri, async () => true);
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(ignore)).toString(),
            "# existing\r\nkeep.txt\r\n/observations/samples/\r\n");
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(readme)).toString(), "User instructions");
        await config.update("samplesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("summariesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    });

    test("right-clicking a folder creates the folders inside it and points the settings there", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) {
            this.skip();
            return;
        }
        const config = () => vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        const plant = vscode.Uri.joinPath(workspace.uri, "plant-a");
        await vscode.workspace.fs.createDirectory(plant);
        try {
            await createWotFolders(plant, async () => false);
            assert.deepStrictEqual(["samplesFolder", "summariesFolder", "modelsFolder"].map((name) => config().get(name)),
                ["plant-a/samples", "plant-a/summaries", "plant-a/models"]);
            for (const name of ["samples", "summaries", "models"]) { await vscode.workspace.fs.stat(vscode.Uri.joinPath(plant, name)); }
            await createWotFolders(vscode.Uri.joinPath(plant, "samples"), async () => false);
            assert.strictEqual(config().get("samplesFolder"), "plant-a/samples", "clicking a Thing Model folder means its parent");
            await assert.rejects(async () => vscode.workspace.fs.stat(vscode.Uri.joinPath(plant, "samples", "samples")));
            const file = vscode.Uri.joinPath(plant, "notes.txt");
            await vscode.workspace.fs.writeFile(file, Buffer.from("x"));
            await createWotFolders(file, async () => false);
            assert.strictEqual(config().get("modelsFolder"), "plant-a/models", "a file keeps the configured folders");
        } finally {
            for (const name of ["samplesFolder", "summariesFolder", "modelsFolder"]) {
                await config().update(name, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            }
            await vscode.workspace.fs.delete(plant, { recursive: true });
        }
    });
});

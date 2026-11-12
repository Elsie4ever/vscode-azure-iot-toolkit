// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { importDoProfile, importDoSamples, doProfileCodec } from "../../src/wot/vscode/doImport";
import { configurationSection, configuredFolder } from "../../src/wot/vscode/folders";
import { profileSamples } from "../../src/wot/vscode/review";
import { sampleWorkspace } from "../../src/wot/vscode/samples";

suite("DO P2 import workflow", () => {
    test("imports local samples and Kusto JSON, preserves prior outputs and uses the offline DO schema", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) { this.skip(); return; }
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const source = vscode.Uri.joinPath(workspace.uri, "do-import-owned.json");
        const tables = vscode.Uri.joinPath(workspace.uri, "do-import-owned.expected.json");
        const created = [source, tables];
        try {
            const commands = await vscode.commands.getCommands(true);
            assert.ok(commands.includes("azure-iot-toolkit.wot.importSamples"));
            assert.ok(commands.includes("azure-iot-toolkit.wot.importProfile"));
            await vscode.workspace.fs.writeFile(source, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.sample.json")));
            await vscode.workspace.fs.writeFile(tables, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.expected.json")));
            const first = await importDoSamples(context, source); created.push(first);
            const second = await importDoSamples(context, source); created.push(second);
            assert.notStrictEqual(first.toString(), second.toString());
            const codec = await doProfileCodec(context);
            const profile = codec.parse(Buffer.from(await vscode.workspace.fs.readFile(first)).toString("utf8"));
            await assert.rejects(profileSamples(first), /DO profiles/);
            await assert.rejects(importDoSamples(context, first), /Select Observation samples/);
            await assert.rejects(importDoProfile(context, [tables, tables, tables, tables, tables]), /up to four/);
            assert.strictEqual(sampleWorkspace(vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "owned.do-profile.json")), undefined);
            assert.strictEqual(profile.entityShapes[0].FieldCount, 22);
            assert.strictEqual(profile.overview[0].UntypedEntities, 3);
            const imported = await importDoProfile(context, [tables]); created.push(imported);
            assert.strictEqual(codec.parse(Buffer.from(await vscode.workspace.fs.readFile(imported)).toString("utf8")).local.membershipComplete, false);
            const document = await vscode.workspace.openTextDocument(first);
            await vscode.window.showTextDocument(document);
            const edit = new vscode.WorkspaceEdit();
            const offset = document.getText().indexOf('"Observations": 100') + '"Observations": '.length;
            edit.replace(first, new vscode.Range(document.positionAt(offset), document.positionAt(offset + 3)), '"invalid-count"');
            assert.ok(await vscode.workspace.applyEdit(edit));
            const deadline = Date.now() + 10000;
            while (!vscode.languages.getDiagnostics(first).length && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            const diagnostics = vscode.languages.getDiagnostics(first);
            assert.ok(diagnostics.some((item) => item.message.includes("integer")));
            assert.ok(!diagnostics.some((item) => item.message.includes("version") || item.message.includes("groups")),
                "The old telemetry profile schema must not also match DO profiles.");
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const uri of created) { await vscode.workspace.fs.delete(uri); }
        }
    });

    test("modelsFolder overrides the legacy alias and per-file cap is resource-scoped", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const source = vscode.Uri.joinPath(workspace.uri, "do-cap-owned.json");
        let output: vscode.Uri | undefined;
        try {
            await config.update("modelFolder", "legacy-models", vscode.ConfigurationTarget.WorkspaceFolder);
            assert.ok(configuredFolder(workspace, "modelsFolder").path.endsWith("/legacy-models"));
            await config.update("modelsFolder", "do-models", vscode.ConfigurationTarget.WorkspaceFolder);
            assert.ok(configuredFolder(workspace, "modelFolder").path.endsWith("/do-models"));
            await config.update("maxObservationsPerFile", 2, vscode.ConfigurationTarget.WorkspaceFolder);
            assert.strictEqual(vscode.workspace.getConfiguration(configurationSection, workspace.uri).get("maxObservationsPerFile"), 2);
            assert.strictEqual(vscode.workspace.getConfiguration(configurationSection, vscode.workspace.workspaceFolders[0].uri).get("maxObservationsPerFile"), 1000);
            await vscode.workspace.fs.writeFile(source, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.sample.json")));
            output = await importDoSamples(context, source);
            assert.ok(output);
            const profile = (await doProfileCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(output)).toString("utf8"));
            assert.strictEqual(profile.overview[0].Observations, 2);
            assert.strictEqual(profile.local.membershipComplete, false);
            assert.ok(profile.local.files[0].truncated);
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            if (output) { await vscode.workspace.fs.delete(output); }
            await vscode.workspace.fs.delete(source);
            for (const name of ["modelFolder", "modelsFolder", "maxObservationsPerFile"]) {
                await config.update(name, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            }
        }
    });
});

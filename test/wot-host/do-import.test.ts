// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { importDataSummary, importDoSamples } from "../../src/wot/vscode/doImport";
import { dataSummaryCodec } from "../../src/wot/vscode/schemas";
import { configurationSection, configuredFolder } from "../../src/wot/vscode/folders";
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
            assert.ok(commands.includes("azure-iot-toolkit.wot.importDataSummary"));
            await vscode.workspace.fs.writeFile(source, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.sample.json")));
            await vscode.workspace.fs.writeFile(tables, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.expected.json")));
            const first = await importDoSamples(context, source); created.push(first);
            const second = await importDoSamples(context, source); created.push(second);
            assert.notStrictEqual(first.toString(), second.toString());
            const codec = await dataSummaryCodec(context);
            const summary = codec.parse(Buffer.from(await vscode.workspace.fs.readFile(first)).toString("utf8"));
            await assert.rejects(importDoSamples(context, first), /Select Observation samples/);
            await assert.rejects(importDataSummary(context, Array(7).fill(tables)), /up to six/);
            assert.strictEqual(sampleWorkspace(vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "owned.data-summary.json")), undefined);
            assert.strictEqual(sampleWorkspace(vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "owned.tm.json")), undefined);
            assert.strictEqual(sampleWorkspace(vscode.Uri.joinPath(configuredFolder(workspace, "samplesFolder"), "owned.tm.review.json")), undefined);
            assert.strictEqual(summary.entityShapes[0].FieldCount, 22);
            assert.strictEqual(summary.overview[0].UntypedEntities, 3);
            const imported = await importDataSummary(context, [tables]); created.push(imported);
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
                "The old telemetry summary schema must not also match device data summaries.");
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const uri of created) { await vscode.workspace.fs.delete(uri); }
        }
    });

    test("modelsFolder and per-file cap are resource-scoped", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")) };
        const source = vscode.Uri.joinPath(workspace.uri, "do-cap-owned.json");
        let output: vscode.Uri | undefined;
        try {
            await config.update("modelsFolder", "do-models", vscode.ConfigurationTarget.WorkspaceFolder);
            assert.ok(configuredFolder(workspace, "modelsFolder").path.endsWith("/do-models"));
            await config.update("maxObservationsPerFile", 2, vscode.ConfigurationTarget.WorkspaceFolder);
            assert.strictEqual(vscode.workspace.getConfiguration(configurationSection, workspace.uri).get("maxObservationsPerFile"), 2);
            assert.strictEqual(vscode.workspace.getConfiguration(configurationSection, vscode.workspace.workspaceFolders[0].uri).get("maxObservationsPerFile"), 100000);
            await vscode.workspace.fs.writeFile(source, await vscode.workspace.fs.readFile(
                vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-thermopro.sample.json")));
            output = await importDoSamples(context, source);
            assert.ok(output);
            const summary = (await dataSummaryCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(output)).toString("utf8"));
            assert.strictEqual(summary.overview[0].Observations, 2);
            assert.strictEqual(summary.local.membershipComplete, false);
            assert.ok(summary.local.files[0].truncated);
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            if (output) { await vscode.workspace.fs.delete(output); }
            await vscode.workspace.fs.delete(source);
            for (const name of ["modelsFolder", "maxObservationsPerFile"]) {
                await config.update(name, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            }
        }
    });
});

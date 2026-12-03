// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { generateDoModels } from "../../src/wot/vscode/doGeneration";
import { dataSummaryCodec } from "../../src/wot/vscode/doImport";
import { configurationSection } from "../../src/wot/vscode/folders";
import { mainModelFor, modelPreviewViewType, previewModelCommand, revealPointer } from "../../src/wot/vscode/modelPreview";

suite("WoT Thing Model preview", () => {
    const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")), subscriptions: [] as vscode.Disposable[] };
    let workspace: vscode.WorkspaceFolder;
    let input: vscode.Uri;
    let output: vscode.Uri;

    suiteSetup(async function () {
        workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        await vscode.extensions.getExtension("vsciot-vscode.azure-iot-toolkit")?.activate();
        input = vscode.Uri.joinPath(workspace.uri, "model-preview.data-summary.json");
        output = vscode.Uri.joinPath(workspace.uri, "model-preview-models");
        const reference = Buffer.from(await vscode.workspace.fs.readFile(
            vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "prompts", "reference", "fabric-example.data-summary.json"))).toString("utf8");
        const codec = await dataSummaryCodec(context);
        await vscode.workspace.fs.writeFile(input, Buffer.from(codec.serialize(codec.parse(reference))));
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update("modelsFolder", "model-preview-models", vscode.ConfigurationTarget.WorkspaceFolder);
    });
    suiteTeardown(async () => {
        if (!workspace) { return; }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.workspace.fs.delete(input);
        try { await vscode.workspace.fs.delete(output, { recursive: true }); } catch { /* nothing generated */ }
        try { await vscode.workspace.fs.delete(vscode.Uri.joinPath(workspace.uri, ".wot"), { recursive: true }); } catch { /* no notes */ }
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update("modelsFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    });

    async function until(check: () => boolean, message: string): Promise<void> {
        const deadline = Date.now() + 5000;
        while (!check() && Date.now() < deadline) { await new Promise((resolve) => setTimeout(resolve, 100)); }
        assert.ok(check(), message);
    }

    test("any model of a device type opens one preview beside it, which follows edits and jumps to properties", async () => {
        const result = await generateDoModels(context, input, false, { showReview: false });
        const main = result.mainModels[0];
        const component = result.models.find((uri) => uri.path.endsWith("-thermostat.tm.json"));
        assert.strictEqual((await mainModelFor(component)).toString(), main.toString(), "a component belongs to its main model");
        const panel = await vscode.commands.executeCommand<vscode.WebviewPanel>(previewModelCommand, component);
        assert.ok(panel && panel.viewType === modelPreviewViewType);
        await until(() => panel.title === "Preview Device 1", "the panel is titled after the main model");
        assert.ok(panel.webview.html.includes("Content-Security-Policy") && !panel.webview.html.includes("unsafe-inline"));
        assert.strictEqual(await vscode.commands.executeCommand<vscode.WebviewPanel>(previewModelCommand, main), panel, "the same device type reuses its preview");
        const editor = await revealPointer(component, "/properties/fanSpeed", panel.viewColumn);
        assert.notStrictEqual(editor.viewColumn, panel.viewColumn, "the JSON opens next to the preview, never over it");
        assert.strictEqual(editor.document.getText(editor.selection), "\"fanSpeed\"");
        const document = await vscode.workspace.openTextDocument(main);
        const model = JSON.parse(document.getText());
        model.title = "Renamed thermostat";
        const edit = new vscode.WorkspaceEdit();
        edit.replace(main, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), JSON.stringify(model, null, 2));
        assert.ok(await vscode.workspace.applyEdit(edit));
        await until(() => panel.title === "Preview Renamed thermostat", "unsaved edits update the preview");
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        panel.dispose();
        assert.strictEqual(await vscode.commands.executeCommand(previewModelCommand, input), undefined, "only Thing Model files have a preview");
    });
});

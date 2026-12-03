// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { withInstructions } from "../../src/wot/core/summary/view";
import { generateDoModels } from "../../src/wot/vscode/doGeneration";
import { dataSummaryCodec } from "../../src/wot/vscode/doImport";
import { configurationSection } from "../../src/wot/vscode/folders";
import { fakeAnswer, promptRows } from "./copilot";

suite("WoT model hints in the code editor", () => {
    const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")), subscriptions: [] as vscode.Disposable[] };
    let workspace: vscode.WorkspaceFolder;
    let input: vscode.Uri;
    let output: vscode.Uri;
    let counter = 0;

    suiteSetup(async function () {
        workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        await vscode.extensions.getExtension("vsciot-vscode.azure-iot-toolkit")?.activate();
    });
    setup(async () => {
        const index = ++counter;
        input = vscode.Uri.joinPath(workspace.uri, `model-hints-${index}.data-summary.json`);
        output = vscode.Uri.joinPath(workspace.uri, `model-hints-models-${index}`);
        const codec = await dataSummaryCodec(context);
        const reference = Buffer.from(await vscode.workspace.fs.readFile(
            vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "prompts", "reference", "fabric-example.data-summary.json"))).toString("utf8");
        await vscode.workspace.fs.writeFile(input, Buffer.from(codec.serialize(withInstructions(codec.parse(reference), "The devices are room thermostats."))));
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        await config.update("modelsFolder", `model-hints-models-${index}`, vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("ai.enabled", true, vscode.ConfigurationTarget.WorkspaceFolder);
    });
    teardown(async () => {
        for (const document of vscode.workspace.textDocuments.filter((item) => item.isDirty)) {
            await vscode.window.showTextDocument(document);
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.workspace.fs.delete(input);
        try { await vscode.workspace.fs.delete(output, { recursive: true }); } catch { /* nothing generated */ }
        try { await vscode.workspace.fs.delete(vscode.Uri.joinPath(workspace.uri, ".wot"), { recursive: true }); } catch { /* no notes */ }
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        for (const name of ["modelsFolder", "ai.enabled"]) { await config.update(name, undefined, vscode.ConfigurationTarget.WorkspaceFolder); }
    });

    async function hints(uri: vscode.Uri, count: number): Promise<vscode.Diagnostic[]> {
        const deadline = Date.now() + 5000;
        let found: vscode.Diagnostic[] = [];
        while (Date.now() < deadline) {
            found = vscode.languages.getDiagnostics(uri).filter((item) => item.source === "Copilot");
            if (found.length === count) { return found; }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return found;
    }

    test("summary instructions reach Copilot; guesses and suggestions show as hints with quick fixes in the model file", async () => {
        // Everything Copilot writes is confident (no hints) except one low-confidence unit guess; it also suggests a range. Metadata fields are
        // described as state, so no rule-based exclusion suggestions add hints of their own.
        const prompts: string[] = [];
        const result = await generateDoModels(context, input, true, {
            confirm: async () => true, request: async (text) => {
                prompts.push(text);
                const humidity = promptRows(text).find((row) => row.source === "measurement" && row.path === "humidity");
                return fakeAnswer(text, (row) => ({
                    ...(row.id === humidity?.id ? { title: undefined, description: undefined, unit: "percent", confidence: "low", evidence: "Values between 40 and 60." } : {}),
                    ...(["metadata", "duplicate"].includes(row.suggestedClass) ? { class: "state" } : {}),
                }), humidity ? { suggestions: [{ id: humidity.id, kind: "range", proposedValue: [0, 100], confidence: "medium",
                    rationale: "Relative humidity is a percentage." }] } : {});
            },
        });
        assert.strictEqual(result.source, "copilot");
        assert.ok(prompts[0].includes("The devices are room thermostats."));
        const uri = result.mainModels[0];
        assert.ok(vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.path.endsWith(uri.path.split("/").pop()), "model opens in the code editor");
        const found = await hints(uri, 2);
        assert.strictEqual(found.length, 2);
        assert.ok(found.every((item) => item.severity === vscode.DiagnosticSeverity.Information));
        const range = found.find((item) => item.code === "wot.suggestion");
        assert.ok(range && range.message.includes("Copilot suggests the range 0 to 100"));
        const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", uri, range.range);
        const apply = actions.find((action) => action.title === "Add range 0 to 100");
        assert.ok(apply && apply.edit && apply.command);
        assert.ok(await vscode.workspace.applyEdit(apply.edit));
        await vscode.commands.executeCommand(apply.command.command, ...apply.command.arguments);
        const document = vscode.window.activeTextEditor.document;
        const humidity = JSON.parse(document.getText()).properties.humidity;
        assert.deepStrictEqual([humidity.minimum, humidity.maximum, humidity.unit], [0, 100, "percent"]);
        const left = await hints(uri, 1);
        assert.deepStrictEqual(left.map((item) => item.code), ["wot.copilot.guess"]);
        const unit = left[0];
        assert.ok(unit.message.includes("Copilot guessed this unit (low confidence)"));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, unit.range, JSON.stringify("relative humidity percent"));
        assert.ok(await vscode.workspace.applyEdit(edit));
        assert.strictEqual((await hints(uri, 0)).length, 0, "editing a guessed value clears its hint");
        await vscode.commands.executeCommand("undo");
        const restored = await hints(uri, 1);
        const keep = (await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", uri, restored[0].range))
            .find((action) => action.title === "Keep this guess");
        assert.ok(keep && keep.command);
        await vscode.commands.executeCommand(keep.command.command, ...keep.command.arguments);
        assert.strictEqual((await hints(uri, 0)).length, 0);
        const notes = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.notes[0])).toString("utf8"));
        assert.ok(notes.properties.length > 0, "notes stay for the model preview once every hint is resolved");
    });
});

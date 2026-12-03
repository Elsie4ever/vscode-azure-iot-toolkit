// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { draftDoReply, GenerationContext } from "../../src/wot/core/ai/doGeneration";
import { GenerationCancelled } from "../../src/wot/core/output";
import { isObject } from "../../src/wot/core/detect";
import { loadValidator } from "../../src/wot/vscode/common";
import { dataSummaryCodec } from "../../src/wot/vscode/doImport";
import { generateDoModels } from "../../src/wot/vscode/doGeneration";
import { configurationSection } from "../../src/wot/vscode/folders";
import { ReviewNotes } from "../../src/wot/core/ai/review";
import { fakeAnswer } from "./copilot";

suite("DO generic generation host workflow", () => {
    const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")), subscriptions: [] as vscode.Disposable[] };
    let workspace: vscode.WorkspaceFolder;
    let input: vscode.Uri;
    let output: vscode.Uri;
    let counter = 0;
    const developer: GenerationContext = { org: "contoso", confirmedTypes: [], instructions: "", includeDeviceNames: false };

    suiteSetup(async function () {
        workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        await vscode.extensions.getExtension("vsciot-vscode.azure-iot-toolkit")?.activate();
    });
    setup(async () => {
        const index = ++counter;
        input = vscode.Uri.joinPath(workspace.uri, `do-generation-owned-${index}.data-summary.json`);
        output = vscode.Uri.joinPath(workspace.uri, `do-generation-owned-${index}`);
        const exported = await vscode.workspace.fs.readFile(
            vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "bugbash-hub-2.data-summary.json"));
        const codec = await dataSummaryCodec(context);
        const summary = codec.importTables([{ name: "bugbash-hub-2.data-summary.json", text: Buffer.from(exported).toString("utf8") }]);
        await vscode.workspace.fs.writeFile(input, Buffer.from(codec.serialize(summary)));
        await vscode.workspace.fs.createDirectory(output);
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        await config.update("modelsFolder", `do-generation-owned-${index}`, vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("ai.enabled", true, vscode.ConfigurationTarget.WorkspaceFolder);
    });
    teardown(async () => {
        context.subscriptions.splice(0).forEach((entry) => entry.dispose());
        for (const document of vscode.workspace.textDocuments) {
            if (document.isDirty) {
                await vscode.window.showTextDocument(document);
                await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
            }
        }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.workspace.fs.delete(input);
        await vscode.workspace.fs.delete(output, { recursive: true });
        try { await vscode.workspace.fs.delete(vscode.Uri.joinPath(workspace.uri, ".wot"), { recursive: true }); } catch { /* no review notes */ }
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        for (const setting of ["modelsFolder", "ai.enabled", "includeDeviceNames", "confirmedTypes"]) {
            await config.update(setting, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        }
    });

    async function baseline() {
        const summary = (await dataSummaryCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(input)).toString("utf8"));
        return draftDoReply(summary, developer, await loadValidator(context));
    }

    test("new commands replace retired commands and settings", async () => {
        const commands = await vscode.commands.getCommands(true);
        for (const name of ["generateModels", "generateModelsWithCopilot"]) {
            assert.ok(commands.includes("azure-iot-toolkit.wot." + name));
        }
        for (const name of ["generate", "generateWithCopilot", "createSchemaFolder", "reviewTelemetry", "generateSummary", "previewPrompt", "reviewLedger", "reviewModel"]) {
            assert.ok(!commands.includes("azure-iot-toolkit.wot." + name));
        }
        const manifest: unknown = vscode.extensions.getExtension("vsciot-vscode.azure-iot-toolkit")?.packageJSON;
        assert.ok(isObject(manifest));
        const contributions = manifest.contributes; assert.ok(isObject(contributions));
        const configuration = contributions.configuration; assert.ok(isObject(configuration));
        const properties = configuration.properties; assert.ok(isObject(properties));
        for (const name of ["schemaFolder", "modelFolder", "promptOnNewSchema", "developerNotes"]) {
            assert.ok(!Object.prototype.hasOwnProperty.call(properties, configurationSection + "." + name));
        }
    });

    test("deterministic models persist without LM calls; review notes live outside the models folder", async () => {
        const expected = await baseline();
        const result = await generateDoModels(context, input, false, {
            showReview: false, request: async () => { assert.fail("Deterministic generation must not request an LM."); },
        });
        assert.strictEqual(result.source, "deterministic");
        assert.strictEqual(result.models.length, expected.models.length);
        const validate = await loadValidator(context);
        for (const uri of result.models) {
            const model = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
            assert.deepStrictEqual(validate(model), []);
        }
        assert.ok((await vscode.workspace.fs.readDirectory(output)).every(([name]) => name.endsWith(".tm.json")));
        assert.strictEqual(result.notes.length, result.mainModels.length);
        for (const uri of result.notes) {
            assert.ok(uri.path.includes("/.wot/review/"));
            const notes: ReviewNotes = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
            assert.strictEqual(notes.assignmentScope, "all-shape-devices");
            assert.strictEqual(notes.source, "deterministic");
            assert.deepStrictEqual(notes.interpretations, []);
            assert.ok(notes.models.every((file) => file.endsWith(".tm.json")));
        }
        const firstText = await vscode.workspace.fs.readFile(result.models[0]);
        let offered: vscode.Uri | undefined;
        await assert.rejects(generateDoModels(context, input, false, { showReview: false, useNewFolder: async (_existing, next) => { offered = next; return false; } }),
            GenerationCancelled);
        assert.deepStrictEqual(await vscode.workspace.fs.readFile(result.models[0]), firstText);
        const again = await generateDoModels(context, input, false, { showReview: false, useNewFolder: async () => true });
        assert.ok(again.newFolder);
        assert.strictEqual(again.folder.toString(), offered.toString());
        assert.strictEqual(again.folder.path, output.path + "-2");
        assert.deepStrictEqual(await vscode.workspace.fs.readFile(result.models[0]), firstText, "earlier drafts are never overwritten");
        assert.ok(again.notes.every((uri) => uri.path.split("/").pop().startsWith(output.path.split("/").pop() + "-2.")));
        for (const uri of result.notes) { await vscode.workspace.fs.stat(uri); }
        await vscode.workspace.fs.delete(again.folder, { recursive: true });
        for (const uri of again.notes) { await vscode.workspace.fs.delete(uri); }
    });

    test("one data-sharing consent covers every part and repair; instructions are sent but the prompt is never shown", async () => {
        const instructions = "add more properties for battery status";
        let confirmations = 0; const requests: string[] = [];
        const result = await generateDoModels(context, input, true, {
            showReview: false, instructions, confirm: async () => { confirmations++; return true; },
            request: async (text) => {
                requests.push(text);
                assert.ok(!/urn:azureiot:adr:/i.test(text));
                return requests.length === 1 ? JSON.stringify({ models: [] }) : fakeAnswer(text);
            },
        });
        assert.strictEqual(result.source, "copilot");
        assert.strictEqual(result.attempts, requests.length);
        assert.deepStrictEqual([result.described, result.failures], [result.fields, []]);
        assert.strictEqual(confirmations, 1);
        const model = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.mainModels[0])).toString("utf8"));
        assert.ok(Object.values(model.properties).some((property: { title?: string }) => property.title?.startsWith("Title ")), "Copilot's titles are in the model");
        assert.ok(requests[0].includes("# REFERENCE EXAMPLE (not the developer's data)"));
        assert.ok(requests[0].includes(instructions));
        assert.ok(requests[1].includes("REPAIR"));
        assert.ok(!vscode.workspace.textDocuments.some((document) => document.getText().includes("# REFERENCE EXAMPLE")));
    });

    test("instruction-requested additions are saved with their Copilot notes", async () => {
        const instructions = "add more properties for battery status";
        const reply = await baseline();
        const main = reply.models.find((model) => model.role === "main");
        const result = await generateDoModels(context, input, true, {
            showReview: false, instructions, confirm: async () => true, request: async (text) => fakeAnswer(text, () => ({}), text.includes("Part 1 of") ? {
                additions: [{ deviceType: main.deviceType, name: "batteryStatus", type: "string", title: "Battery status",
                    description: "Requested by the developer.", rationale: "The instructions ask for battery status." }],
            } : {}),
        });
        assert.strictEqual(result.source, "copilot");
        const model = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.models[reply.models.indexOf(main)])).toString("utf8"));
        assert.deepStrictEqual(model.properties.batteryStatus, { type: "string", title: "Battery status", description: "Requested by the developer.",
            readOnly: true, observable: true });
        const notes: ReviewNotes = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.notes[0])).toString("utf8"));
        assert.strictEqual(notes.source, "copilot");
        assert.ok(notes.interpretations.some((item) => item.pointer === "/properties/batteryStatus" && item.aspect === "title"));
    });

    test("confirmed reuse still targets devices carrying unconfirmed IDs", async () => {
        const codec = await dataSummaryCodec(context);
        const summary = codec.parse(Buffer.from(await vscode.workspace.fs.readFile(input)).toString("utf8"));
        const confirmed = "urn:contoso:do:model:existing-device:1";
        summary.entityShapes[0].ExistingEntityTypeIds.push(confirmed);
        await vscode.workspace.fs.writeFile(input, Buffer.from(codec.serialize(summary)));
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update(
            "confirmedTypes", [confirmed], vscode.ConfigurationTarget.WorkspaceFolder);
        const result = await generateDoModels(context, input, false, { showReview: false });
        const notes: ReviewNotes = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.notes[0])).toString("utf8"));
        assert.strictEqual(notes.assignmentScope, "untyped-or-unconfirmed-shape-devices");
        const recommendation = notes.deviceType.recommendation;
        assert.strictEqual(recommendation.action, "assign-existing-type");
        assert.strictEqual(recommendation.existingTypeId, confirmed);
    });

    test("invalid replies fall back after two repairs and disabled Copilot never calls the provider", async () => {
        let calls = 0;
        const result = await generateDoModels(context, input, true, {
            showReview: false, instructions: "", confirm: async () => true, request: async () => { calls++; return "invalid JSON"; },
        });
        assert.strictEqual(calls, 3);
        assert.strictEqual(result.source, "deterministic");
        assert.ok(result.failures.length);
        for (const uri of [...result.models, ...result.notes]) { await vscode.workspace.fs.delete(uri); }
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update("ai.enabled", false, vscode.ConfigurationTarget.WorkspaceFolder);
        const disabled = await generateDoModels(context, input, true, {
            showReview: false, request: async () => { assert.fail("Disabled Copilot must not call the provider."); },
        });
        assert.strictEqual(disabled.source, "deterministic");
        assert.ok(disabled.failures.length);
    });

    test("declined consent and full entity IDs in instructions make no request or draft output", async () => {
        await assert.rejects(generateDoModels(context, input, true, {
            instructions: "", confirm: async () => false, request: async () => { assert.fail("Declined prompts must not be sent."); },
        }), GenerationCancelled);
        assert.deepStrictEqual(await vscode.workspace.fs.readDirectory(output), []);
        await assert.rejects(generateDoModels(context, input, true, {
            instructions: "rename urn:azureiot:adr:contoso-plant:registrydevice:example",
            confirm: async () => { assert.fail("Unsafe instructions must be rejected before consent."); },
            request: async () => { assert.fail("Entity IDs must not be sent."); },
        }), /full device IDs/i);
        assert.deepStrictEqual(await vscode.workspace.fs.readDirectory(output), []);
    });

    test("live model diagnostics still flag a missing ID after schema-flow retirement", async () => {
        const result = await generateDoModels(context, input, false, { showReview: false });
        const uri = result.models[0];
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document);
        const model: unknown = JSON.parse(document.getText());
        assert.ok(isObject(model));
        delete model.id;
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), JSON.stringify(model));
        assert.ok(await vscode.workspace.applyEdit(edit));
        const deadline = Date.now() + 10000;
        while (!vscode.languages.getDiagnostics(uri).some((item) => item.code === "wot.id.required") && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.ok(vscode.languages.getDiagnostics(uri).some((item) => item.code === "wot.id.required" && item.severity === vscode.DiagnosticSeverity.Error));
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    });
});

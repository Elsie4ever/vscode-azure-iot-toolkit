// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { DataSummary } from "../../src/wot/core/summary/model";
import { generateDoModels } from "../../src/wot/vscode/doGeneration";
import { dataSummaryCodec } from "../../src/wot/vscode/doImport";
import { configurationSection } from "../../src/wot/vscode/folders";
import { applyClassification, applyMessage, parseMessage, summaryEditorViewType, summaryViewHtml } from "../../src/wot/vscode/summaryEditor";
import { importDoSamples } from "../../src/wot/vscode/doImport";

suite("WoT data summary editor", () => {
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
        input = vscode.Uri.joinPath(workspace.uri, `summary-editor-${index}.data-summary.json`);
        output = vscode.Uri.joinPath(workspace.uri, `summary-editor-models-${index}`);
        await vscode.workspace.fs.copy(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "prompts", "reference", "fabric-example.data-summary.json"), input);
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update("modelsFolder", `summary-editor-models-${index}`, vscode.ConfigurationTarget.WorkspaceFolder);
    });
    teardown(async () => {
        await vscode.commands.executeCommand("workbench.action.files.revert");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.workspace.fs.delete(input);
        try { await vscode.workspace.fs.delete(output, { recursive: true }); } catch { /* no drafts generated */ }
        await vscode.workspace.getConfiguration(configurationSection, workspace.uri).update("modelsFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    });

    test("summary files open in the visual editor by default", async () => {
        await vscode.commands.executeCommand("vscode.open", input);
        const deadline = Date.now() + 5000;
        let tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        while (!(tab instanceof vscode.TabInputCustom) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        }
        assert.ok(tab instanceof vscode.TabInputCustom);
        assert.strictEqual(tab.viewType, summaryEditorViewType);
        assert.strictEqual(tab.uri.toString(), input.toString());
    });

    test("webview HTML allows only the nonce script and local resources", () => {
        const webview = { cspSource: "vscode-webview://test", asWebviewUri: (uri: vscode.Uri) => uri } as unknown as vscode.Webview;
        const html = summaryViewHtml(webview, vscode.Uri.file("/root"));
        const nonce = /script-src 'nonce-([^']+)'/.exec(html);
        assert.ok(nonce);
        assert.ok(html.includes(`<script nonce="${nonce[1]}"`));
        assert.ok(html.includes("default-src 'none'"));
        assert.ok(!/unsafe-eval|script-src[^;]*unsafe-inline/.test(html));
    });

    test("webview messages are validated strictly", () => {
        assert.deepStrictEqual(parseMessage({ type: "classify", source: "measurement", path: "temperature", value: "counter" }),
            { type: "classify", source: "measurement", path: "temperature", value: "counter" });
        assert.deepStrictEqual(parseMessage({ type: "classify", source: "measurement", path: "temperature", value: null }),
            { type: "classify", source: "measurement", path: "temperature", value: null });
        for (const bad of [null, "ready", { type: "classify", source: 1, path: "x", value: "counter" },
            { type: "classify", source: "measurement", path: "x", value: "<script>" }, { type: "generate", copilot: "yes" }, { type: "run" }]) {
            assert.strictEqual(parseMessage(bad), undefined);
        }
        assert.deepStrictEqual(parseMessage({ type: "generate", copilot: false, extra: 1 }), { type: "generate", copilot: false });
        assert.deepStrictEqual(parseMessage({ type: "setContext", source: "measurement", path: "t", unit: "volt", description: "" }),
            { type: "setContext", source: "measurement", path: "t", unit: "volt", description: "" });
        assert.deepStrictEqual(parseMessage({ type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"] }] }), { type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"] }] });
        assert.deepStrictEqual(parseMessage({ type: "addSamples" }), { type: "addSamples" });
        assert.deepStrictEqual(parseMessage({ type: "setIncluded", source: "measurement", path: "t", included: false }),
            { type: "setIncluded", source: "measurement", path: "t", included: false });
        assert.deepStrictEqual(parseMessage({ type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"], title: "Pump", description: "A pump.", id: "urn:c:pump:1" }] }),
            { type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"], title: "Pump", description: "A pump.", id: "urn:c:pump:1" }] });
        for (const bad of [{ type: "setIncluded", source: "measurement", path: "t" }, { type: "setIncluded", source: "measurement", path: "t", included: "no" },
            { type: "setTag", source: "measurement", path: "t", class: "message-metadata" }, { type: "createTag", name: "Air" },
            { type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"], title: 1 }] }, { type: "setDeviceTypes", groups: [{ name: "A", shapes: ["x"], description: "x".repeat(2001) }] }]) {
            assert.strictEqual(parseMessage(bad), undefined, JSON.stringify(bad));
        }
        assert.deepStrictEqual(parseMessage({ type: "copyQuery" }), { type: "copyQuery" });
        for (const bad of [{ type: "setContext", source: "m", path: "t", unit: "x".repeat(101), description: "" },
            { type: "setContext", source: "m", path: "t", unit: 1, description: "" },
            { type: "setDeviceTypes", groups: [{ name: "A", shapes: [1] }] }, { type: "setDeviceTypes", groups: "A" }]) {
            assert.strictEqual(parseMessage(bad), undefined);
        }
    });

    test("field facts and device type groups are undoable edits that generation uses", async () => {
        const codec = await dataSummaryCodec(context);
        const document = await vscode.workspace.openTextDocument(input);
        const shape = codec.parse(document.getText()).entityShapes[0].Shape;
        await applyMessage(document, codec, { type: "setContext", source: "measurement", path: "humidity", unit: "percent", description: "Relative humidity." });
        await applyMessage(document, codec, { type: "setDeviceTypes", groups: [{ name: "Room Sensor", shapes: [shape] }] });
        const decided: DataSummary = codec.parse(document.getText());
        assert.deepStrictEqual(decided.decisions?.deviceTypes, [{ name: "Room Sensor", shapes: [shape] }]);
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand("undo");
        assert.strictEqual(codec.parse(document.getText()).decisions?.deviceTypes, undefined);
        await vscode.commands.executeCommand("redo");
        await assert.rejects(applyMessage(document, codec, { type: "setDeviceTypes", groups: [{ name: "A", shapes: ["unknown"] }] }), /existing shapes/);
        await applyMessage(document, codec, { type: "setIncluded", source: "measurement", path: "noiseLevel", included: false });
        await applyMessage(document, codec, { type: "setDeviceTypes", groups: [{ name: "Room Sensor", shapes: [shape], description: "Sensor that measures room air.",
            id: "urn:contoso:models:room-sensor:2" }] });
        await assert.rejects(applyMessage(document, codec, { type: "setDeviceTypes", groups: [{ name: "Room Sensor", shapes: [shape], id: "room sensor" }] }), /absolute URI/);
        assert.strictEqual(parseMessage({ type: "setDeviceTypes", groups: [{ name: "A", shapes: [shape], id: "x".repeat(301) }] }), undefined);
        assert.ok(await document.save());
        const result = await generateDoModels(context, input, false, { showReview: false });
        assert.ok(result.models.some((uri) => uri.path.endsWith("/room-sensor.tm.json")));
        const main = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.models[0])).toString("utf8"));
        assert.deepStrictEqual([main.id, main.title, main.description], ["urn:contoso:models:room-sensor:2", "Room Sensor", "Sensor that measures room air."]);
        assert.deepStrictEqual([main.properties.humidity.unit, main.properties.humidity.description], ["percent", "Relative humidity."]);
        assert.strictEqual(main.properties.humidity["@type"], undefined, "no tag labels");
        assert.strictEqual(main["@context"], "https://www.w3.org/2022/wot/td/v1.1");
        assert.strictEqual(main.properties.noiseLevel, undefined, "a field left out of the model is not generated");
    });

    test("sample imports record their files, carry decisions on re-import, and the export query is bundled", async () => {
        const sample = vscode.Uri.joinPath(context.extensionUri, "test", "wot", "fixtures", "do-components.sample.csv");
        const first = await importDoSamples(context, [sample], { workspace });
        const codec = await dataSummaryCodec(context);
        const summary = codec.parse(Buffer.from(await vscode.workspace.fs.readFile(first)).toString("utf8"));
        assert.deepStrictEqual(summary.local?.sources, [sample.toString()]);
        const second = await importDoSamples(context, [sample], { workspace, decisions: { version: 1,
            fieldContext: [{ source: "measurement", path: "temperature", unit: "degree Celsius" }, { source: "measurement", path: "missing", unit: "volt" }] } });
        const carried = codec.parse(Buffer.from(await vscode.workspace.fs.readFile(second)).toString("utf8"));
        assert.deepStrictEqual(carried.decisions, { version: 1, fieldContext: [{ source: "measurement", path: "temperature", unit: "degree Celsius" }] });
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        for (const uri of [first, second]) { await vscode.workspace.fs.delete(uri); }
        const query = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "queries", "sample-export.kql"))).toString("utf8");
        assert.ok(query.includes("YourDOObservationTable") && query.includes("cloudEvents_iothubdtsubject"));
    });

    test("categories are undoable document edits and generation uses them once saved", async () => {
        const codec = await dataSummaryCodec(context);
        const document = await vscode.workspace.openTextDocument(input);
        await applyClassification(document, codec, "measurement", "temperature", "message-metadata");
        assert.ok(document.isDirty);
        const decided: DataSummary = codec.parse(document.getText());
        assert.deepStrictEqual(decided.decisions?.classifications, [{ source: "measurement", path: "temperature", class: "message-metadata" }]);
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand("undo");
        assert.strictEqual(codec.parse(document.getText()).decisions, undefined);
        await vscode.commands.executeCommand("redo");
        assert.ok(await document.save());
        const result = await generateDoModels(context, input, false, { showReview: false });
        const main = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(result.models[0])).toString("utf8"));
        assert.ok(!main.properties.temperature);
        assert.ok(main.properties.humidity);
    });
});

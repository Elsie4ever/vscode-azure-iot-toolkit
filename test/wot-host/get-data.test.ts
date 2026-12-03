// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { dataSummaryCodec } from "../../src/wot/vscode/doImport";
import { exportQueryText, storedExport, storeExport } from "../../src/wot/vscode/fabric";
import { configurationSection, configuredFolder } from "../../src/wot/vscode/folders";
import { GetDataPanel, parseGetDataMessage } from "../../src/wot/vscode/getData";
import { applyExactRanges, parseMessage } from "../../src/wot/vscode/summaryEditor";

class MemoryState implements vscode.Memento {
    private readonly values = new Map<string, unknown>();
    keys(): readonly string[] { return [...this.values.keys()]; }
    get<T>(key: string, fallback?: T): T { return (this.values.has(key) ? this.values.get(key) : fallback) as T; }
    async update(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
}

suite("WoT getting device data", () => {
    const context = { extensionUri: vscode.Uri.file(path.resolve(__dirname, "../../..")), subscriptions: [] as vscode.Disposable[], workspaceState: new MemoryState() };
    let workspace: vscode.WorkspaceFolder;

    suiteSetup(async function () {
        workspace = vscode.workspace.workspaceFolders?.[1];
        if (!workspace) { this.skip(); return; }
        await vscode.extensions.getExtension("vsciot-vscode.azure-iot-toolkit")?.activate();
    });

    test("page and editor messages are validated", () => {
        assert.deepStrictEqual(parseGetDataMessage({ type: "setOptions", options: { telemetry: " TelemetryRaw ", twin: "", days: 7, devices: 200 } }),
            { type: "setOptions", options: { telemetry: "TelemetryRaw", twin: "", days: 7, devices: 200 } });
        assert.strictEqual(parseGetDataMessage({ type: "setOptions", options: { telemetry: "T", twin: "", days: 0, devices: 200 } }), undefined);
        assert.strictEqual(parseGetDataMessage({ type: "dropUris", uris: [42] }), undefined);
        assert.deepStrictEqual(parseGetDataMessage({ type: "remove", index: 1 }), { type: "remove", index: 1 });
        assert.deepStrictEqual(parseMessage({ type: "copyTwinQuery", devices: ["meter-1"] }), { type: "copyTwinQuery", devices: ["meter-1"] });
        assert.strictEqual(parseMessage({ type: "copyTwinQuery", devices: "meter-1" }), undefined);
        assert.deepStrictEqual(parseMessage({ type: "exactRanges", extra: true }), { type: "exactRanges" });
        assert.deepStrictEqual(parseMessage({ type: "dropText", name: "a.csv", text: "x" }), { type: "dropText", name: "a.csv", text: "x" });
    });

    test("table names are remembered per workspace and used by the export query", async () => {
        await assert.rejects(storeExport(context, { telemetry: "bad name", twin: "", days: 7, devices: 200 }), /Table names/);
        await storeExport(context, { telemetry: "TelemetryRaw", twin: "PropertiesRaw", days: 3, devices: 50 });
        assert.deepStrictEqual(storedExport(context), { telemetry: "TelemetryRaw", twin: "PropertiesRaw", days: 3, devices: 50 });
        const query = await exportQueryText(context);
        assert.ok(query.includes("union isfuzzy=true ['TelemetryRaw'], ['PropertiesRaw']") && query.includes("let AnalysisWindow = 3d;"));
        assert.ok((await exportQueryText(context, { tables: { twin: "PropertiesRaw" }, deviceIds: ["meter-1"] })).includes("dynamic([\"meter-1\"])"));
    });

    test("pasted rows are saved as a sample and become a Device Data Summary", async () => {
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        await config.update("samplesFolder", "get-data-samples", vscode.ConfigurationTarget.WorkspaceFolder);
        await config.update("summariesFolder", "get-data-summaries", vscode.ConfigurationTarget.WorkspaceFolder);
        const samples = configuredFolder(workspace, "samplesFolder"), summaries = configuredFolder(workspace, "summariesFolder");
        try {
            const rows = ["data\tuser_headers"];
            for (let index = 0; index < 6; index++) {
                rows.push(`${JSON.stringify({ entity_id: "", event_kind: "measurement", event_time: new Date(Date.UTC(2026, 10, 6, 10, index)).toISOString(),
                    payload: { value: { flowLpm: 150 + index } } })}\t{"cloudEvents_subject":"pump-1"}`);
            }
            await vscode.env.clipboard.writeText(rows.join("\r\n"));
            const panel = await GetDataPanel.show(context, workspace);
            await panel.handle({ type: "paste" });
            const saved = await vscode.workspace.fs.readDirectory(samples);
            assert.strictEqual(saved.length, 1);
            assert.ok(/^pasted-rows-\d{8}-\d{6}\.jsonl$/.test(saved[0][0]));
            await panel.handle({ type: "create" });
            const created = (await vscode.workspace.fs.readDirectory(summaries)).map(([name]) => name);
            assert.strictEqual(created.length, 1);
            const summary = (await dataSummaryCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(summaries, created[0]))).toString("utf8"));
            assert.deepStrictEqual(summary.local.entities.map((entity) => entity.id), ["pump-1"]);
            assert.deepStrictEqual(summary.fieldReport.map((row) => row.Path), ["flowLpm"]);
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const folder of [samples, summaries]) { try { await vscode.workspace.fs.delete(folder, { recursive: true }); } catch { /* not created */ } }
            await config.update("samplesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
            await config.update("summariesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        }
    });

    test("files added from outside the page (Explorer right-click) wait for Create instead of importing at once", async () => {
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        await config.update("summariesFolder", "get-data-explorer-summaries", vscode.ConfigurationTarget.WorkspaceFolder);
        const summaries = configuredFolder(workspace, "summariesFolder");
        const file = vscode.Uri.joinPath(workspace.uri, "get-data-explorer.jsonl");
        const rows = Array.from({ length: 6 }, (_value, index) => JSON.stringify({ entity_id: "meter-7", event_kind: "measurement",
            event_time: new Date(Date.UTC(2026, 10, 6, 10, index)).toISOString(), payload: { value: { kwh: index } } }));
        await vscode.workspace.fs.writeFile(file, Buffer.from(rows.join("\n")));
        try {
            const panel = await GetDataPanel.show(context, workspace);
            await panel.addFiles([file]);
            await assert.rejects(async () => vscode.workspace.fs.readDirectory(summaries), vscode.FileSystemError, "nothing is imported until Create is selected");
            await panel.handle({ type: "create" });
            const created = (await vscode.workspace.fs.readDirectory(summaries)).map(([name]) => name);
            const summary = (await dataSummaryCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(summaries, created[0]))).toString("utf8"));
            assert.deepStrictEqual(summary.local.entities.map((entity) => entity.id), ["meter-7"]);
        } finally {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            try { await vscode.workspace.fs.delete(summaries, { recursive: true }); } catch { /* not created */ }
            await vscode.workspace.fs.delete(file);
            await config.update("summariesFolder", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
        }
    });

    test("statistics results become exact ranges as an undoable edit", async () => {
        const input = vscode.Uri.joinPath(workspace.uri, "get-data-exact.data-summary.json");
        await vscode.workspace.fs.copy(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "prompts", "reference", "fabric-example.data-summary.json"), input, { overwrite: true });
        try {
            const codec = await dataSummaryCodec(context);
            const document = await vscode.workspace.openTextDocument(input);
            const field = codec.parse(document.getText()).fieldReport.find((row) => row.ObservedType === "number");
            const result = await applyExactRanges(document, codec, [{ EntityId: "any", Source: field.Source, Path: field.Path, Min: -5, Max: 50, Count: 10 }]);
            assert.deepStrictEqual([result.fields, result.ignored], [1, 0]);
            assert.deepStrictEqual(codec.parse(document.getText()).local.exactRanges.map((row) => [row.Path, row.Min, row.Max]), [[field.Path, -5, 50]]);
            await assert.rejects(applyExactRanges(document, codec, [{ a: 1 }]), /not statistics query results/);
            await vscode.window.showTextDocument(document);
            await vscode.commands.executeCommand("undo");
            assert.strictEqual(codec.parse(document.getText()).local?.exactRanges, undefined);
        } finally {
            await vscode.commands.executeCommand("workbench.action.files.revert");
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            await vscode.workspace.fs.delete(input);
        }
    });
});

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { randomBytes } from "crypto";
import * as vscode from "vscode";
import { draftWithTargets, FieldTarget } from "../core/ai/doGeneration";
import { isObject } from "../core/detect";
import { ExactImport, withExactRanges } from "../core/summary/exact";
import { DeviceTypeDecision, FieldClass, fieldClasses } from "../core/summary/model";
import { isStatisticsRows, recordsFromText } from "../core/telemetry/paste";
import { buildSummaryView, withAffordance, withClassification, withDeviceTypes, withFieldContext, withIncluded, withInstructions, withNullable } from "../core/summary/view";
import { ModelValidator } from "../core/validate";
import { loadValidator } from "./common";
import { addSamplesToSummary, dataSummaryCodec } from "./doImport";
import { exportQueryText, FabricContext, isStatisticsFile, readFileRecords, saveSampleRows, statisticsQueryText, storedExport, twinTable } from "./fabric";
import { chooseWorkspace, configurationSection } from "./folders";

export const summaryEditorViewType = "azure-iot-toolkit.wot.dataSummaryEditor";
type Context = Pick<vscode.ExtensionContext, "extensionUri" | "subscriptions"> & FabricContext;
type Codec = Awaited<ReturnType<typeof dataSummaryCodec>>;

/** Messages the webview may send; anything else is ignored. */
export type ViewMessage =
    | { type: "ready" }
    | { type: "classify"; source: string; path: string; value: FieldClass | null }
    | { type: "setIncluded"; source: string; path: string; included: boolean }
    | { type: "setContext"; source: string; path: string; unit: string; description: string }
    | { type: "setDeviceTypes"; groups: DeviceTypeDecision[] }
    | { type: "setInstructions"; text: string }
    | { type: "setNullable"; source: string; path: string; allowed: boolean }
    | { type: "setAffordance"; source: string; path: string; kind: "property" | "event" }
    | { type: "generate"; copilot: boolean }
    | { type: "addSamples" }
    | { type: "copyQuery" }
    | { type: "openText" }
    | { type: "copyTwinQuery"; devices: string[] }
    | { type: "exactRanges" }
    | { type: "importStatistics" }
    | { type: "pasteRows" }
    | { type: "dropUris"; uris: string[] }
    | { type: "dropText"; name: string; text: string };

const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

export function parseMessage(value: unknown): ViewMessage | undefined {
    if (!isObject(value)) { return undefined; }
    if (["ready", "openText", "addSamples", "copyQuery", "exactRanges", "importStatistics", "pasteRows"].includes(value.type as string)) {
        return { type: value.type as "ready" };
    }
    if (value.type === "copyTwinQuery" && Array.isArray(value.devices) && value.devices.length <= 1000 && value.devices.every((id) => text(id, 256))) {
        return { type: "copyTwinQuery", devices: value.devices as string[] };
    }
    if (value.type === "dropUris" && Array.isArray(value.uris) && value.uris.length <= 100 && value.uris.every((uri) => text(uri, 4096))) {
        return { type: "dropUris", uris: value.uris as string[] };
    }
    if (value.type === "dropText" && text(value.name, 260) && text(value.text, 50 * 1024 * 1024)) { return { type: "dropText", name: value.name, text: value.text }; }
    if (value.type === "generate" && typeof value.copilot === "boolean") { return { type: "generate", copilot: value.copilot }; }
    if (value.type === "classify" && text(value.source, 200) && text(value.path, 2000) &&
        (value.value === null || fieldClasses.includes(value.value as FieldClass))) {
        return { type: "classify", source: value.source, path: value.path, value: value.value as FieldClass | null };
    }
    if (value.type === "setIncluded" && text(value.source, 200) && text(value.path, 2000) && typeof value.included === "boolean") {
        return { type: "setIncluded", source: value.source, path: value.path, included: value.included };
    }
    if (value.type === "setContext" && text(value.source, 200) && text(value.path, 2000) && text(value.unit, 100) && text(value.description, 1000)) {
        return { type: "setContext", source: value.source, path: value.path, unit: value.unit, description: value.description };
    }
    if (value.type === "setInstructions" && text(value.text, 2000)) { return { type: "setInstructions", text: value.text }; }
    if (value.type === "setNullable" && text(value.source, 200) && text(value.path, 2000) && typeof value.allowed === "boolean") {
        return { type: "setNullable", source: value.source, path: value.path, allowed: value.allowed };
    }
    if (value.type === "setAffordance" && text(value.source, 200) && text(value.path, 2000) && (value.kind === "property" || value.kind === "event")) {
        return { type: "setAffordance", source: value.source, path: value.path, kind: value.kind };
    }
    const optional = (item: unknown, max: number): boolean => item === undefined || text(item, max);
    if (value.type === "setDeviceTypes" && Array.isArray(value.groups) && value.groups.length <= 512 && value.groups.every((group) =>
        isObject(group) && text(group.name, 100) && Array.isArray(group.shapes) && group.shapes.length <= 512 &&
        group.shapes.every((shape) => text(shape, 1024 * 1024)) && optional(group.title, 200) && optional(group.description, 2000) && optional(group.id, 300))) {
        return { type: "setDeviceTypes", groups: (value.groups as DeviceTypeDecision[]).map((group) => ({ name: group.name, shapes: [...group.shapes],
            ...(group.title !== undefined ? { title: group.title } : {}), ...(group.description !== undefined ? { description: group.description } : {}),
            ...(group.id !== undefined ? { id: group.id } : {}) })) };
    }
    return undefined;
}

export function summaryViewHtml(webview: vscode.Webview, root: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, "scripts", "summary-view.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, "summary-view.css"));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}"><title>Device data summary</title></head>
<body><div id="app" aria-live="polite">Loading device data summary…</div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}

/** Records a change to the developer decisions as a normal, undoable document edit. */
async function replaceDocument(document: vscode.TextDocument, text: string): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
    if (!await vscode.workspace.applyEdit(edit)) { throw new Error("Could not update the data summary."); }
}

export async function applyClassification(document: vscode.TextDocument, codec: Codec, source: string, path: string, value: FieldClass | undefined): Promise<void> {
    await replaceDocument(document, codec.serialize(withClassification(codec.parse(document.getText()), source, path, value)));
}

export async function applyMessage(document: vscode.TextDocument, codec: Codec, message: ViewMessage): Promise<boolean> {
    const summary = codec.parse(document.getText());
    if (message.type === "classify") {
        await replaceDocument(document, codec.serialize(withClassification(summary, message.source, message.path, message.value ?? undefined)));
    } else if (message.type === "setIncluded") {
        await replaceDocument(document, codec.serialize(withIncluded(summary, message.source, message.path, message.included)));
    } else if (message.type === "setContext") {
        await replaceDocument(document, codec.serialize(withFieldContext(summary, message.source, message.path, message.unit, message.description)));
    } else if (message.type === "setDeviceTypes") {
        await replaceDocument(document, codec.serialize(withDeviceTypes(summary, message.groups)));
    } else if (message.type === "setInstructions") {
        await replaceDocument(document, codec.serialize(withInstructions(summary, message.text)));
    } else if (message.type === "setNullable") {
        await replaceDocument(document, codec.serialize(withNullable(summary, message.source, message.path, message.allowed)));
    } else if (message.type === "setAffordance") {
        await replaceDocument(document, codec.serialize(withAffordance(summary, message.source, message.path, message.kind)));
    } else {
        return false;
    }
    return true;
}

export class DataSummaryEditorProvider implements vscode.CustomTextEditorProvider {
    /** Open editors per summary file, so commands can show a tab or field in them. */
    static readonly panels = new Map<string, Set<vscode.WebviewPanel>>();
    constructor(private readonly context: Context) { }

    async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
        const key = document.uri.toString();
        const open = DataSummaryEditorProvider.panels.get(key) || new Set<vscode.WebviewPanel>();
        open.add(panel); DataSummaryEditorProvider.panels.set(key, open);
        panel.onDidDispose(() => { open.delete(panel); if (!open.size) { DataSummaryEditorProvider.panels.delete(key); } });
        const root = vscode.Uri.joinPath(this.context.extensionUri, "resources", "wot", "summary-view");
        panel.webview.options = { enableScripts: true, localResourceRoots: [root] };
        panel.webview.html = summaryViewHtml(panel.webview, root);
        const codec = await dataSummaryCodec(this.context);
        let validator: ModelValidator | undefined;
        try { validator = await loadValidator(this.context); } catch { validator = undefined; }
        const post = (): void => {
            try {
                const config = vscode.workspace.getConfiguration(configurationSection, document.uri);
                const confirmed = config.get<string[]>("confirmedTypes", []);
                const summary = codec.parse(document.getText());
                const organization = config.get<string>("organization", "example");
                let targets: FieldTarget[] = [];
                try {
                    if (validator) {
                        targets = draftWithTargets(summary, { org: organization, confirmedTypes: confirmed,
                            instructions: "", includeDeviceNames: false }, validator).targets;
                    }
                } catch { targets = []; }
                void panel.webview.postMessage({ type: "view", view: buildSummaryView(summary, confirmed, targets, organization) });
            } catch (error) {
                void panel.webview.postMessage({ type: "error", message: error instanceof Error ? error.message : "The data summary could not be read." });
            }
        };
        const subscriptions = [
            vscode.workspace.onDidChangeTextDocument((event) => { if (event.document === document) { post(); } }),
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration(`${configurationSection}.confirmedTypes`, document.uri) ||
                    event.affectsConfiguration(`${configurationSection}.organization`, document.uri)) { post(); }
            }),
            panel.webview.onDidReceiveMessage((value) => this.handle(document, parseMessage(value), post, codec)),
        ];
        panel.onDidDispose(() => subscriptions.forEach((entry) => entry.dispose()));
    }

    private async handle(document: vscode.TextDocument, message: ViewMessage | undefined, post: () => void, codec: Codec): Promise<void> {
        try {
            if (!message) { return; }
            if (message.type === "ready") { post(); return; }
            if (message.type === "openText") { await vscode.commands.executeCommand("vscode.openWith", document.uri, "default"); return; }
            if (message.type === "copyQuery") {
                const stored = storedExport(this.context);
                await vscode.env.clipboard.writeText(await exportQueryText(this.context));
                void vscode.window.showInformationMessage(stored.telemetry || stored.twin ?
                    vscode.l10n.t("Fabric export query copied for {0}. Run it in your Eventhouse, then drop the result on this editor or use Add samples.",
                        [stored.telemetry, stored.twin].filter(Boolean).join(" and ")) :
                    vscode.l10n.t("Fabric export query copied. In your Eventhouse, replace YourDOObservationTable with the accelerator table " +
                        "(for example TelemetryRaw or PropertiesRaw), run it, export the result as CSV, then use Add samples."));
                return;
            }
            if (message.type === "copyTwinQuery") {
                const table = await twinTable(this.context);
                if (!table) { return; }
                await vscode.env.clipboard.writeText(await exportQueryText(this.context, {
                    tables: { twin: table }, ...(message.devices.length ? { deviceIds: message.devices } : {}) }));
                void vscode.window.showInformationMessage(message.devices.length ?
                    vscode.l10n.t("Twin export query copied for {0} devices. Run it in Fabric, then drop the result on this editor.", message.devices.length) :
                    vscode.l10n.t("Twin export query copied. Run it in Fabric, then drop the result on this editor."));
                return;
            }
            if (message.type === "exactRanges") {
                const name = document.uri.path.split("/").pop().replace(/\.data-summary\.json$/i, "");
                await vscode.env.clipboard.writeText(statisticsQueryText(this.context, codec.parse(document.getText()), name));
                const importLabel = vscode.l10n.t("Import result…");
                const answer = await vscode.window.showInformationMessage(vscode.l10n.t(
                    "Statistics query copied. Run it in your Eventhouse and export the result as CSV, then import it here (or drop it on this editor)."), importLabel);
                if (answer === importLabel) { await this.importStatistics(document, codec); }
                return;
            }
            if (message.type === "importStatistics") { await this.importStatistics(document, codec); return; }
            if (message.type === "pasteRows" || message.type === "dropText") {
                const clipboard = message.type === "pasteRows" ? await vscode.env.clipboard.readText() : message.text;
                if (!clipboard.trim()) { throw new Error("The clipboard is empty. In Fabric, click in the result grid, press Ctrl+A, then Ctrl+C."); }
                const records = await recordsFromText(clipboard);
                if (isStatisticsRows(records)) { await this.applyExact(document, codec, records); return; }
                const workspace = vscode.workspace.getWorkspaceFolder(document.uri) || await chooseWorkspace(document.uri);
                if (!workspace) { return; }
                await this.addSamples(document, [await saveSampleRows(workspace, message.type === "dropText" ? message.name : "pasted-rows", records)]);
                return;
            }
            if (message.type === "dropUris") {
                const uris = message.uris.map((value) => vscode.Uri.parse(value, true));
                if (uris.some((uri) => uri.scheme !== "file")) { throw new Error("Only local files can be added."); }
                if (uris.length === 1 && await isStatisticsFile(uris[0])) { await this.applyExact(document, codec, await readFileRecords(uris[0])); return; }
                await this.addSamples(document, uris);
                return;
            }
            if (message.type === "addSamples") {
                await this.addSamples(document);
                return;
            }
            if (message.type === "generate") {
                if (document.isDirty && !await document.save()) { throw new Error("Save the data summary before generating."); }
                await vscode.commands.executeCommand(message.copilot ? "azure-iot-toolkit.wot.generateModelsWithCopilot" : "azure-iot-toolkit.wot.generateModels", document.uri);
                return;
            }
            await applyMessage(document, codec, message);
        } catch (error) {
            void vscode.window.showErrorMessage(error instanceof Error ? error.message : "The data summary could not be updated.");
            post();
        }
    }

    private async addSamples(document: vscode.TextDocument, files?: vscode.Uri[]): Promise<void> {
        if (document.isDirty && !await document.save()) { throw new Error("Save the data summary before adding samples."); }
        await addSamplesToSummary(this.context, document.uri, files);
    }

    private async importStatistics(document: vscode.TextDocument, codec: Codec): Promise<void> {
        const files = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: vscode.l10n.t("Import exact ranges"),
            title: vscode.l10n.t("Import the statistics query result"), filters: { "CSV / JSON / JSON Lines": ["csv", "json", "jsonl", "ndjson"] } });
        if (files?.length) { await this.applyExact(document, codec, await readFileRecords(files[0])); }
    }

    /** Stores statistics query rows in the summary as an undoable edit. */
    private async applyExact(document: vscode.TextDocument, codec: Codec, records: unknown[]): Promise<void> {
        const result = await applyExactRanges(document, codec, records);
        void vscode.window.showInformationMessage(vscode.l10n.t("Exact ranges imported for {0} numeric fields from {1} devices{2}.", result.fields, result.devices,
            result.ignored ? vscode.l10n.t("; {0} rows did not match this summary and were ignored", result.ignored) : ""));
    }
}

/** Replaces the summary's exact ranges with statistics query rows, as one undoable edit. */
export async function applyExactRanges(document: vscode.TextDocument, codec: Codec, records: unknown[]): Promise<ExactImport> {
    if (!isStatisticsRows(records)) { throw new Error("These rows are not statistics query results (columns EntityId, Source, Path, Min, Max, Count)."); }
    const result = withExactRanges(codec.parse(document.getText()), records);
    await replaceDocument(document, codec.serialize(result.summary));
    return result;
}

export const showInSummaryCommand = "azure-iot-toolkit.wot.showInSummary";
export interface ShowInSummary { tab?: "deviceTypes" | "properties"; source?: string; path?: string; filter?: string; }

export function registerDataSummaryEditor(context: Context): vscode.Disposable {
    return vscode.Disposable.from(
        vscode.window.registerCustomEditorProvider(summaryEditorViewType, new DataSummaryEditorProvider(context), { supportsMultipleEditorsPerDocument: true }),
        // Shows a tab, and optionally selects a field, in the open editors of a summary file.
        vscode.commands.registerCommand(showInSummaryCommand, async (uri: vscode.Uri, show: ShowInSummary = {}) => {
            const panels = uri instanceof vscode.Uri ? DataSummaryEditorProvider.panels.get(uri.toString()) : undefined;
            const tab = ["deviceTypes", "properties"].includes(show.tab) ? show.tab : undefined;
            const selected = typeof show.source === "string" && typeof show.path === "string" ? JSON.stringify([show.source, show.path]) : undefined;
            for (const panel of panels || []) {
                await panel.webview.postMessage({ type: "show", ...(tab ? { tab } : {}), ...(selected ? { selected } : {}),
                    ...(typeof show.filter === "string" ? { text: show.filter.slice(0, 200) } : {}) });
            }
            return !!panels?.size;
        }));
}

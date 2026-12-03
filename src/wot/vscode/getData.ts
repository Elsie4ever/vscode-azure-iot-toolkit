// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// The Get device data page: fills in the Fabric export query with the developer's tables, then collects exported files,
// dropped files or rows pasted from the Fabric result grid, and creates the Device Data Summary from them.

import { randomBytes } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { isObject } from "../core/detect";
import { tableProblem } from "../core/summary/queries";
import { describeKinds, isStatisticsRows, recordsFromText, RowKinds } from "../core/telemetry/paste";
import { fileTelemetrySource } from "../core/telemetry/source";
import { toObservation } from "../core/samples/observation";
import { reportCommandError } from "./common";
import { importDoSamples } from "./doImport";
import { exportQueryText, FabricContext, saveSampleRows, storedExport, StoredExport, storeExport } from "./fabric";
import { chooseWorkspace } from "./folders";

export const getDataViewType = "azure-iot-toolkit.wot.getData";
/** The Azure IoT accelerator workload for Fabric Real-Time Intelligence, which writes the DO Observation columns the export query reads. */
export const acceleratorUrl = "https://dev.azure.com/msazure/One/_git/azure-iot-accelerator-workload-for-fabric-rti-internal";
type Context = FabricContext & Pick<vscode.ExtensionContext, "subscriptions">;

export type GetDataMessage =
    | { type: "ready" | "copyQuery" | "browse" | "paste" | "create" | "openAccelerator" }
    | { type: "setOptions"; options: StoredExport }
    | { type: "dropUris"; uris: string[] }
    | { type: "dropText"; name: string; text: string }
    | { type: "remove"; index: number };

const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

export function parseGetDataMessage(value: unknown): GetDataMessage | undefined {
    if (!isObject(value)) { return undefined; }
    if (["ready", "copyQuery", "browse", "paste", "create", "openAccelerator"].includes(value.type as string)) { return { type: value.type as "ready" }; }
    if (value.type === "setOptions" && isObject(value.options)) {
        const options = value.options;
        const whole = (item: unknown, max: number): item is number => typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= max;
        if (text(options.telemetry, 256) && text(options.twin, 256) && whole(options.days, 365) && whole(options.devices, 10000)) {
            return { type: "setOptions", options: { telemetry: options.telemetry.trim(), twin: options.twin.trim(), days: options.days, devices: options.devices } };
        }
    }
    if (value.type === "dropUris" && Array.isArray(value.uris) && value.uris.length <= 100 && value.uris.every((uri) => text(uri, 4096))) {
        return { type: "dropUris", uris: value.uris as string[] };
    }
    if (value.type === "dropText" && text(value.name, 260) && text(value.text, 50 * 1024 * 1024)) { return { type: "dropText", name: value.name, text: value.text }; }
    if (value.type === "remove" && typeof value.index === "number" && Number.isInteger(value.index) && value.index >= 0) { return { type: "remove", index: value.index }; }
    return undefined;
}

/** Counts rows and data kinds of a sample file without keeping it in memory. */
export async function describeFile(uri: vscode.Uri): Promise<{ kinds: RowKinds; statistics: boolean }> {
    const kinds: RowKinds = { rows: 0, telemetry: 0, twin: 0, other: 0 };
    let statistics = false;
    for await (const record of fileTelemetrySource(uri.fsPath).records({ isCancellationRequested: false })) {
        if (!kinds.rows) { statistics = isStatisticsRows([record]); }
        kinds.rows++;
        let kind: string | undefined;
        try { kind = toObservation(record)?.event_kind; } catch { kind = undefined; }
        if (kind === "lifecycle") { kinds.twin++; } else if (kind) { kinds.telemetry++; } else { kinds.other++; }
        if (kinds.rows >= 1000000) { break; }
    }
    return { kinds, statistics };
}

interface Source { uri: vscode.Uri; label: string; detail: string; }

export class GetDataPanel {
    private static current: GetDataPanel | undefined;
    private readonly sources: Source[] = [];
    private busy = "";

    static async show(context: Context, folder?: vscode.WorkspaceFolder): Promise<GetDataPanel | undefined> {
        if (GetDataPanel.current) { GetDataPanel.current.panel.reveal(); return GetDataPanel.current; }
        const workspace = folder || await chooseWorkspace();
        if (!workspace) { return undefined; }
        const root = vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "get-data");
        const panel = vscode.window.createWebviewPanel(getDataViewType, vscode.l10n.t("Get device data"), vscode.ViewColumn.Active,
            { enableScripts: true, localResourceRoots: [root], retainContextWhenHidden: true });
        panel.webview.html = getDataHtml(panel.webview, root);
        GetDataPanel.current = new GetDataPanel(context, workspace, panel);
        return GetDataPanel.current;
    }

    private constructor(private readonly context: Context, private readonly workspace: vscode.WorkspaceFolder, readonly panel: vscode.WebviewPanel) {
        const listener = panel.webview.onDidReceiveMessage((value) => this.handle(parseGetDataMessage(value)));
        panel.onDidDispose(() => { listener.dispose(); GetDataPanel.current = undefined; });
    }

    private post(): void {
        void this.panel.webview.postMessage({ type: "state", options: storedExport(this.context), busy: this.busy,
            sources: this.sources.map(({ label, detail }) => ({ label, detail })) });
    }

    private async add(uri: vscode.Uri, label = path.basename(uri.fsPath)): Promise<void> {
        if (this.sources.some((source) => source.uri.toString() === uri.toString())) { return; }
        const { kinds, statistics } = await describeFile(uri);
        if (statistics) { throw new Error("This file holds exact ranges from the statistics query. Drop it on the Device Data Summary editor instead."); }
        this.sources.push({ uri, label, detail: describeKinds(kinds) });
    }

    private async addText(name: string, text: string, label: string): Promise<void> {
        const records = await recordsFromText(text);
        if (isStatisticsRows(records)) { throw new Error("These rows are exact ranges from the statistics query. Paste them in the Device Data Summary editor instead."); }
        await this.add(await saveSampleRows(this.workspace, name, records), label);
    }

    /** Adds files chosen outside the page (for example from the Explorer's context menu), shown with their rows and data kinds. */
    async addFiles(uris: vscode.Uri[]): Promise<void> {
        this.busy = vscode.l10n.t("Reading rows…");
        this.post();
        try { for (const uri of uris) { await this.add(uri); } }
        catch (error) { await reportCommandError(error); }
        finally {
            this.busy = "";
            if (GetDataPanel.current === this) { this.post(); }
        }
    }

    async handle(message: GetDataMessage | undefined): Promise<void> {
        if (!message) { return; }
        try {
            if (message.type === "ready") { this.post(); return; }
            if (message.type === "openAccelerator") { await vscode.env.openExternal(vscode.Uri.parse(acceleratorUrl)); return; }
            if (message.type === "setOptions") {
                for (const name of [message.options.telemetry, message.options.twin]) { if (tableProblem(name)) { throw new Error(tableProblem(name)); } }
                await storeExport(this.context, message.options);
                return;
            }
            if (message.type === "copyQuery") {
                await vscode.env.clipboard.writeText(await exportQueryText(this.context));
                const stored = storedExport(this.context);
                void vscode.window.showInformationMessage(stored.telemetry || stored.twin ?
                    vscode.l10n.t("Export query copied. Paste it in your Eventhouse KQL queryset and select Run.") :
                    vscode.l10n.t("Export query copied. Replace YourDOObservationTable with your table name, or enter the table names here first."));
                return;
            }
            if (message.type === "remove") { this.sources.splice(message.index, 1); this.post(); return; }
            this.busy = message.type === "create" ? vscode.l10n.t("Creating the Device Data Summary…") : vscode.l10n.t("Reading rows…");
            this.post();
            try {
                if (message.type === "browse") {
                    const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: vscode.l10n.t("Add"),
                        filters: { "CSV / JSON / JSON Lines": ["csv", "json", "jsonl", "ndjson"] } });
                    for (const file of files || []) { await this.add(file); }
                } else if (message.type === "dropUris") {
                    for (const value of message.uris) {
                        const uri = vscode.Uri.parse(value, true);
                        if (uri.scheme !== "file") { throw new Error("Only local files can be added."); }
                        await this.add(uri);
                    }
                } else if (message.type === "dropText") {
                    await this.addText(message.name, message.text, message.name);
                } else if (message.type === "paste") {
                    const clipboard = await vscode.env.clipboard.readText();
                    if (!clipboard.trim()) { throw new Error("The clipboard is empty. In Fabric, click in the result grid, press Ctrl+A, then Ctrl+C."); }
                    await this.addText("pasted-rows", clipboard, vscode.l10n.t("Pasted rows"));
                } else if (message.type === "create") {
                    if (!this.sources.length) { throw new Error("Add at least one file or paste rows first."); }
                    const created = await importDoSamples(this.context, this.sources.map((source) => source.uri), { workspace: this.workspace });
                    if (created) { this.panel.dispose(); }
                    return;
                }
            } finally {
                this.busy = "";
                if (GetDataPanel.current === this) { this.post(); }
            }
        } catch (error) {
            await reportCommandError(error);
        }
    }
}

export function getDataHtml(webview: vscode.Webview, root: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, "main.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, "get-data.css"));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}"><title>Get device data</title></head>
<body><div id="app"><p class="hint">Loading…</p></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// The Get device data page: fills in the Fabric export query with the developer's tables, then collects exported files,
// dropped files or rows pasted from the Fabric result grid, and creates the Device Data Summary from them.

import { randomBytes } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { GetDataRequest, GetDataUpdate, parseGetDataRequest, SampleSourceState } from "../core/messages/getData";
import { tableProblem } from "../core/summary/queries";
import { describeKinds, isStatisticsRows, recordsFromText, RowKinds } from "../core/telemetry/paste";
import { fileTelemetrySource } from "../core/telemetry/source";
import { toObservation } from "../core/samples/observation";
import { reportCommandError } from "./common";
import { importDoSamples } from "./doImport";
import { exportQueryText, FabricContext, saveSampleRows, storedExport, storeExport } from "./fabric";
import { chooseWorkspace } from "./folders";

export const getDataViewType = "azure-iot-toolkit.wot.getData";
/** The Azure IoT accelerator workload for Fabric Real-Time Intelligence, which writes the DO Observation columns the export query reads. */
export const acceleratorUrl = "https://dev.azure.com/msazure/One/_git/azure-iot-accelerator-workload-for-fabric-rti-internal";
type Context = FabricContext & Pick<vscode.ExtensionContext, "subscriptions">;

export { GetDataRequest as GetDataMessage, parseGetDataRequest as parseGetDataMessage } from "../core/messages/getData";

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

interface Source extends SampleSourceState { uri: vscode.Uri; }

/** What a Get data session needs from VS Code; tests can pass their own. */
export interface GetDataServices {
    describe(uri: vscode.Uri): Promise<{ kinds: RowKinds; statistics: boolean }>;
    saveRows(name: string, records: unknown[]): Promise<vscode.Uri>;
    createSummary(uris: vscode.Uri[]): Promise<vscode.Uri | undefined>;
}

/** The files and pasted rows collected on the Get data page, and creating the summary from them. Knows nothing about the webview. */
export class GetDataSession {
    private readonly items: Source[] = [];

    constructor(private readonly services: GetDataServices) { }

    get sources(): SampleSourceState[] { return this.items.map(({ label, detail, hasTelemetry, hasTwin }) => ({ label, detail, hasTelemetry, hasTwin })); }
    get isEmpty(): boolean { return !this.items.length; }

    async addFile(uri: vscode.Uri, label = path.basename(uri.fsPath)): Promise<void> {
        if (this.items.some((source) => source.uri.toString() === uri.toString())) { return; }
        const { kinds, statistics } = await this.services.describe(uri);
        if (statistics) { throw new Error("This file holds exact ranges from the statistics query. Drop it on the Device Data Summary editor instead."); }
        this.items.push({ uri, label, detail: describeKinds(kinds), hasTelemetry: kinds.telemetry > 0, hasTwin: kinds.twin > 0 });
    }

    async addText(name: string, text: string, label: string): Promise<void> {
        const records = await recordsFromText(text);
        if (isStatisticsRows(records)) { throw new Error("These rows are exact ranges from the statistics query. Paste them in the Device Data Summary editor instead."); }
        await this.addFile(await this.services.saveRows(name, records), label);
    }

    remove(index: number): void { this.items.splice(index, 1); }

    async create(): Promise<vscode.Uri | undefined> {
        if (!this.items.length) { throw new Error("Add at least one file or paste rows first."); }
        return this.services.createSummary(this.items.map((source) => source.uri));
    }
}

export class GetDataPanel {
    private static current: GetDataPanel | undefined;
    private readonly session: GetDataSession;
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

    private constructor(private readonly context: Context, workspace: vscode.WorkspaceFolder, readonly panel: vscode.WebviewPanel) {
        this.session = new GetDataSession({
            describe: describeFile,
            saveRows: (name, records) => saveSampleRows(workspace, name, records),
            createSummary: (uris) => importDoSamples(context, uris, { workspace }),
        });
        const listener = panel.webview.onDidReceiveMessage((value) => this.handle(parseGetDataRequest(value)));
        panel.onDidDispose(() => { listener.dispose(); GetDataPanel.current = undefined; });
    }

    private post(): void {
        const update: GetDataUpdate = { type: "state", options: storedExport(this.context), busy: this.busy, sources: this.session.sources };
        void this.panel.webview.postMessage(update);
    }

    /** Adds files chosen outside the page (for example from the Explorer's context menu), shown with their rows and data kinds. */
    async addFiles(uris: vscode.Uri[]): Promise<void> {
        this.busy = vscode.l10n.t("Reading rows…");
        this.post();
        try { for (const uri of uris) { await this.session.addFile(uri); } }
        catch (error) { await reportCommandError(error); }
        finally {
            this.busy = "";
            if (GetDataPanel.current === this) { this.post(); }
        }
    }

    async handle(message: GetDataRequest | undefined): Promise<void> {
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
            if (message.type === "remove") { this.session.remove(message.index); this.post(); return; }
            this.busy = message.type === "create" ? vscode.l10n.t("Creating the Device Data Summary…") : vscode.l10n.t("Reading rows…");
            this.post();
            try {
                if (message.type === "browse") {
                    const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: vscode.l10n.t("Add"),
                        filters: { "CSV / JSON / JSON Lines": ["csv", "json", "jsonl", "ndjson"] } });
                    for (const file of files || []) { await this.session.addFile(file); }
                } else if (message.type === "dropUris") {
                    for (const value of message.uris) {
                        const uri = vscode.Uri.parse(value, true);
                        if (uri.scheme !== "file") { throw new Error("Only local files can be added."); }
                        await this.session.addFile(uri);
                    }
                } else if (message.type === "dropText") {
                    await this.session.addText(message.name, message.text, message.name);
                } else if (message.type === "paste") {
                    const clipboard = await vscode.env.clipboard.readText();
                    if (!clipboard.trim()) { throw new Error("The clipboard is empty. In Fabric, click in the result grid, press Ctrl+A, then Ctrl+C."); }
                    await this.session.addText("pasted-rows", clipboard, vscode.l10n.t("Pasted rows"));
                } else if (message.type === "create") {
                    const created = await this.session.create();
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

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Shared helpers for getting device data from Fabric: the developer's tables (remembered per workspace), the export and
// statistics queries, and pasted or dropped rows saved as sample files.

import * as vscode from "vscode";
import { DataSummary } from "../core/summary/model";
import { defaultExportDays, defaultExportDevices, ExportOptions, exportQuery, statisticsQuery, tableProblem } from "../core/summary/queries";
import { isStatisticsRows } from "../core/telemetry/paste";
import { fileTelemetrySource } from "../core/telemetry/source";
import { ExportSettings } from "../core/messages/getData";
import { configuredFolder } from "./folders";

export type FabricContext = Pick<vscode.ExtensionContext, "extensionUri"> & Partial<Pick<vscode.ExtensionContext, "workspaceState">>;
/** The export options saved for the workspace. */
export type StoredExport = ExportSettings;
const stateKey = "azure-iot-toolkit.wot.fabricExport";

export function storedExport(context: FabricContext): StoredExport {
    const stored = context.workspaceState?.get<Partial<StoredExport>>(stateKey) || {};
    return { telemetry: stored.telemetry || "", twin: stored.twin || "", days: stored.days || defaultExportDays, devices: stored.devices || defaultExportDevices };
}

export async function storeExport(context: FabricContext, value: StoredExport): Promise<void> {
    for (const name of [value.telemetry, value.twin]) { if (tableProblem(name)) { throw new Error(tableProblem(name)); } }
    await context.workspaceState?.update(stateKey, value);
}

async function template(context: FabricContext): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "queries", "sample-export.kql"));
    return Buffer.from(bytes).toString("utf8");
}

/** The export query for the stored tables (or the placeholder when none are set), with optional overrides. */
export async function exportQueryText(context: FabricContext, overrides: Partial<ExportOptions> = {}): Promise<string> {
    const stored = storedExport(context);
    return exportQuery(await template(context), { tables: { telemetry: stored.telemetry, twin: stored.twin }, days: stored.days, devices: stored.devices, ...overrides });
}

/** Asks for the twin table when it is not known yet, and remembers it. */
export async function twinTable(context: FabricContext): Promise<string | undefined> {
    const stored = storedExport(context);
    if (stored.twin) { return stored.twin; }
    const name = await vscode.window.showInputBox({
        title: vscode.l10n.t("Device twin table"), prompt: vscode.l10n.t("Name of the Eventhouse table with twin change events, for example PropertiesRaw"),
        validateInput: (value) => value.trim() ? tableProblem(value) : vscode.l10n.t("Enter a table name."),
    });
    if (!name?.trim()) { return undefined; }
    await storeExport(context, { ...stored, twin: name.trim() });
    return name.trim();
}

export function statisticsQueryText(context: FabricContext, summary: DataSummary, name: string): string {
    const stored = storedExport(context);
    return statisticsQuery(summary, { tables: { telemetry: stored.telemetry, twin: stored.twin }, days: stored.days, name });
}

/** Saves pasted or dropped rows as a JSON Lines sample file in the samples folder and returns it. */
export async function saveSampleRows(workspace: vscode.WorkspaceFolder, name: string, records: unknown[]): Promise<vscode.Uri> {
    const folder = configuredFolder(workspace, "samplesFolder");
    await vscode.workspace.fs.createDirectory(folder);
    const stem = (name.replace(/\.[^.]*$/, "").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "pasted-rows").slice(0, 80);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    const uri = vscode.Uri.joinPath(folder, `${stem}-${stamp}.jsonl`);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(records.map((record) => JSON.stringify(record)).join("\n") + "\n"));
    return uri;
}

/** Reads every record of a local file (CSV, JSON or JSON Lines). */
export async function readFileRecords(uri: vscode.Uri, limit = 1000000): Promise<unknown[]> {
    if (uri.scheme !== "file") { throw new Error("Only local files can be added."); }
    const records: unknown[] = [];
    for await (const record of fileTelemetrySource(uri.fsPath).records({ isCancellationRequested: false })) {
        records.push(record);
        if (records.length > limit) { throw new Error(`The file has more than ${limit.toLocaleString("en-US")} rows.`); }
    }
    return records;
}

/** True when a local file holds statistics query results rather than samples (checked on its first record). */
export async function isStatisticsFile(uri: vscode.Uri): Promise<boolean> {
    if (uri.scheme !== "file" || !/\.(?:csv|json|jsonl|ndjson)$/i.test(uri.path)) { return false; }
    for await (const record of fileTelemetrySource(uri.fsPath).records({ isCancellationRequested: false })) { return isStatisticsRows([record]); }
    return false;
}

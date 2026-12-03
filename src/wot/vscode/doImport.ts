// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { createDataSummaryCodec } from "../core/summary/codec";
import { DataSummary, SummaryDecisions } from "../core/summary/model";
import { summarizeObservations } from "../core/summary/summarize";
import { carryDecisions } from "../core/summary/view";
import { checkCancellation } from "../core/output";
import { fileTelemetrySource } from "../core/telemetry/source";
import { chooseWorkspace, configurationSection, configuredFolder } from "./folders";
import { summaryStem } from "./common";

export const importSamplesCommand = "azure-iot-toolkit.wot.importSamples";
export const importDataSummaryCommand = "azure-iot-toolkit.wot.importDataSummary";
type Context = Pick<vscode.ExtensionContext, "extensionUri">;

export async function dataSummaryCodec(context: Context): Promise<ReturnType<typeof createDataSummaryCodec>> {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "data-summary.schema.json"));
    return createDataSummaryCodec(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

export async function writeDataSummary(context: Context, workspace: vscode.WorkspaceFolder, stem: string, summary: DataSummary): Promise<vscode.Uri> {
    const text = (await dataSummaryCodec(context)).serialize(summary);
    const folder = configuredFolder(workspace, "summariesFolder");
    await vscode.workspace.fs.createDirectory(folder);
    let destination: vscode.Uri | undefined;
    for (let index = 1; index <= 10000; index++) {
        const candidate = vscode.Uri.joinPath(folder, `${stem}${index === 1 ? "" : "-" + index}.data-summary.json`);
        try { await vscode.workspace.fs.stat(candidate); }
        catch (error) {
            if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") { destination = candidate; break; }
            throw error;
        }
    }
    if (!destination) { throw new Error("Too many existing device data summaries with this name; choose a different output folder."); }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(destination, { overwrite: false, contents: Buffer.from(text) });
    if (!await vscode.workspace.applyEdit(edit) || !await (await vscode.workspace.openTextDocument(destination)).save()) {
        throw new Error("Could not save the device data summary; the destination may have changed.");
    }
    await vscode.commands.executeCommand("vscode.open", destination);
    const observations = summary.overview.reduce((sum, row) => sum + row.Observations, 0);
    const observed = summary.local?.origin === "samples" ? summary.local.entities : undefined;
    const total = observed ? observed.length : summary.entityShapes.reduce((sum, row) => sum + row.EntityCount, 0);
    const untyped = observed ? observed.filter((entity) => !entity.typeIds.length).length :
        summary.entityShapes.reduce((sum, row) => sum + row.UntypedEntityCount, 0);
    void vscode.window.showInformationMessage(vscode.l10n.t(
        "DO: {0} observations; {1} devices ({2} typed, {3} untyped); kinds: {4}; {5} shapes; {6} components; {7} warnings. Aggregate imports count shaped devices only.",
        observations, total, total - untyped, untyped, summary.overview.map((row) => row.EventKind).join(", "),
        summary.entityShapes.length, summary.components.length, summary.local?.warnings.length || 0));
    return destination;
}

export async function importDoSamples(context: Context, input?: vscode.Uri | vscode.Uri[],
    options: { workspace?: vscode.WorkspaceFolder; decisions?: SummaryDecisions } = {}): Promise<vscode.Uri | undefined> {
    let files = input ? Array.isArray(input) ? input : [input] : await vscode.window.showOpenDialog({
        title: vscode.l10n.t("Import DO Observation samples"), openLabel: vscode.l10n.t("Import samples"),
        canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "CSV / JSON / JSON Lines": ["csv", "json", "jsonl", "ndjson"] },
    });
    if (!files?.length) { return; }
    const workspace = options.workspace || await chooseWorkspace(files[0]);
    if (!workspace) { return; }
    if (files.length === 1 && (await vscode.workspace.fs.stat(files[0])).type & vscode.FileType.Directory) {
        files = await vscode.workspace.findFiles(new vscode.RelativePattern(files[0], "**/*.{csv,json,jsonl,ndjson}"),
            "**/*{.data-summary,.tm,.tm.review}.json");
    }
    if (!files.length) { throw new Error("No DO sample files were found."); }
    if (files.some((file) => /\.(?:data-summary|tm|tm\.review)\.json$/i.test(file.path))) {
        throw new Error("Select Observation samples, not device data summaries. Use Azure IoT Hub: Import Device Data Summary for the five DO tables and optional fieldDynamics.");
    }
    if (files.some((file) => file.scheme !== "file")) { throw new Error("Streaming DO import currently requires local sample files."); }
    const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
    const summary = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Import and summarize DO Observations locally"), cancellable: true,
    }, async (progress, token) => {
        const result = await summarizeObservations(files.map((file) => fileTelemetrySource(file.fsPath)), {
            maxRecordsPerFile: config.get<number>("maxObservationsPerFile", 100000),
            maxObservationsPerDevice: config.get<number>("maxObservationsPerDevice", 100),
            relatedThreshold: config.get<number>("relatedShapeThreshold", 0.8),
        }, token, (count) => progress.report({ message: vscode.l10n.t("{0} records processed", count) }));
        checkCancellation(token);
        return result;
    });
    summary.local.sources = files.slice(0, 1000).map((file) => file.toString());
    let next = summary;
    if (options.decisions) {
        const carried = carryDecisions(summary, options.decisions);
        next = carried.summary;
        if (carried.dropped) {
            void vscode.window.showWarningMessage(vscode.l10n.t(
                "{0} earlier choices no longer match the new samples (field or device shape changed) and were not carried over.", carried.dropped));
        }
    }
    return writeDataSummary(context, workspace, files.length > 1 ? "sample-set" : summaryStem(files[0]), next);
}

/** Re-imports a summary's original sample files plus newly selected ones, carrying the developer's decisions over. */
export async function addSamplesToSummary(context: Context, summaryUri: vscode.Uri, newFiles?: vscode.Uri[]): Promise<vscode.Uri | undefined> {
    const workspace = vscode.workspace.getWorkspaceFolder(summaryUri) || await chooseWorkspace(summaryUri);
    if (!workspace) { return; }
    const summary = (await dataSummaryCodec(context)).parse(Buffer.from(await vscode.workspace.fs.readFile(summaryUri)).toString("utf8"));
    if (summary.local?.origin !== "samples" || !summary.local.sources?.length) {
        throw new Error("This summary was not imported from local sample files. Run Azure IoT Hub: Import Device Data Samples with all your sample files instead.");
    }
    const available: vscode.Uri[] = [];
    for (const source of summary.local.sources) {
        const uri = vscode.Uri.parse(source, true);
        try { await vscode.workspace.fs.stat(uri); available.push(uri); } catch { /* moved or deleted since the first import */ }
    }
    const added = newFiles || await vscode.window.showOpenDialog({
        title: vscode.l10n.t("Add samples (for example telemetry or device-twin exports)"), openLabel: vscode.l10n.t("Add samples"),
        canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "CSV / JSON / JSON Lines": ["csv", "json", "jsonl", "ndjson"] },
    });
    if (!added?.length) { return; }
    const missing = summary.local.sources.length - available.length;
    if (missing) {
        void vscode.window.showWarningMessage(vscode.l10n.t("{0} original sample files are no longer available and were left out.", missing));
    }
    const known = new Set(available.map((uri) => uri.toString()));
    return importDoSamples(context, [...available, ...added.filter((uri) => !known.has(uri.toString()))], { workspace, decisions: summary.decisions });
}

export async function importDataSummary(context: Context, input?: vscode.Uri[]): Promise<vscode.Uri | undefined> {
    const files = input || await vscode.window.showOpenDialog({
        title: vscode.l10n.t("Import five device data summary tables (plus optional fieldDynamics)"), openLabel: vscode.l10n.t("Import summary"),
        canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "Kusto JSON / CSV": ["json", "csv"] },
    });
    if (!files?.length) { return; }
    if (files.length > 6) { throw new Error("Select one combined device data summary export or up to six table files (five required plus optional fieldDynamics)."); }
    const workspace = await chooseWorkspace(files[0]);
    if (!workspace) { return; }
    const exports: { name: string; text: string }[] = [];
    for (const uri of files) {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.size > 20 * 1024 * 1024) { throw new Error("A device data summary table export exceeds the 20 MiB import limit."); }
        exports.push({ name: uri.path.split("/").pop(), text: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8") });
    }
    const summary = (await dataSummaryCodec(context)).importTables(exports,
        vscode.workspace.getConfiguration(configurationSection, workspace.uri).get<number>("relatedShapeThreshold", 0.8));
    return writeDataSummary(context, workspace, "imported-summary", summary);
}

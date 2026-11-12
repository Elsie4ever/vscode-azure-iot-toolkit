// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { createDoProfileCodec } from "../core/profile/doImport";
import { DoProfile } from "../core/profile/doModel";
import { profileObservations } from "../core/profile/doProfile";
import { checkCancellation } from "../core/output";
import { fileTelemetrySource } from "../core/telemetry/source";
import { chooseWorkspace, configurationSection, configuredFolder } from "./folders";
import { profileStem } from "./review";

export const importSamplesCommand = "azure-iot-toolkit.wot.importSamples";
export const importProfileCommand = "azure-iot-toolkit.wot.importProfile";
type Context = Pick<vscode.ExtensionContext, "extensionUri">;

export async function doProfileCodec(context: Context): Promise<ReturnType<typeof createDoProfileCodec>> {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "do-profile.schema.json"));
    return createDoProfileCodec(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

export async function writeDoProfile(context: Context, workspace: vscode.WorkspaceFolder, stem: string, profile: DoProfile): Promise<vscode.Uri> {
    const text = (await doProfileCodec(context)).serialize(profile);
    const folder = configuredFolder(workspace, "profilesFolder");
    await vscode.workspace.fs.createDirectory(folder);
    let destination: vscode.Uri | undefined;
    for (let index = 1; index <= 10000; index++) {
        const candidate = vscode.Uri.joinPath(folder, `${stem}${index === 1 ? "" : "-" + index}.do-profile.json`);
        try { await vscode.workspace.fs.stat(candidate); }
        catch (error) {
            if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") { destination = candidate; break; }
            throw error;
        }
    }
    if (!destination) { throw new Error("Too many existing DO profiles with this name; choose a different output folder."); }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(destination, { overwrite: false, contents: Buffer.from(text) });
    if (!await vscode.workspace.applyEdit(edit) || !await (await vscode.workspace.openTextDocument(destination)).save()) {
        throw new Error("Could not save the DO profile; the destination may have changed.");
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(destination));
    const observations = profile.overview.reduce((sum, row) => sum + row.Observations, 0);
    const observed = profile.local?.origin === "samples" ? profile.local.entities : undefined;
    const total = observed ? observed.length : profile.entityShapes.reduce((sum, row) => sum + row.EntityCount, 0);
    const untyped = observed ? observed.filter((entity) => !entity.typeIds.length).length :
        profile.entityShapes.reduce((sum, row) => sum + row.UntypedEntityCount, 0);
    void vscode.window.showInformationMessage(vscode.l10n.t(
        "DO: {0} observations; {1} devices ({2} typed, {3} untyped); kinds: {4}; {5} shapes; {6} components; {7} warnings. Aggregate imports count shaped devices only.",
        observations, total, total - untyped, untyped, profile.overview.map((row) => row.EventKind).join(", "),
        profile.entityShapes.length, profile.components.length, profile.local?.warnings.length || 0));
    return destination;
}

export async function importDoSamples(context: Context, input?: vscode.Uri | vscode.Uri[]): Promise<vscode.Uri | undefined> {
    let files = input ? Array.isArray(input) ? input : [input] : await vscode.window.showOpenDialog({
        title: vscode.l10n.t("Import DO Observation samples"), openLabel: vscode.l10n.t("Import samples"),
        canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "JSON / JSON Lines": ["json", "jsonl", "ndjson"] },
    });
    if (!files?.length) { return; }
    const workspace = await chooseWorkspace(files[0]);
    if (!workspace) { return; }
    if (files.length === 1 && (await vscode.workspace.fs.stat(files[0])).type & vscode.FileType.Directory) {
        files = await vscode.workspace.findFiles(new vscode.RelativePattern(files[0], "**/*.{json,jsonl,ndjson}"),
            "**/*{.profile,.do-profile}.json");
    }
    if (!files.length) { throw new Error("No DO sample files were found."); }
    if (files.some((file) => /\.(?:do-profile|profile)\.json$/i.test(file.path))) {
        throw new Error("Select Observation samples, not profile documents. Use WoT: Import Profile for the four DO tables.");
    }
    if (files.some((file) => file.scheme !== "file")) { throw new Error("Streaming DO import currently requires local sample files."); }
    const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
    const profile = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Import and profile DO Observations locally"), cancellable: true,
    }, async (progress, token) => {
        const result = await profileObservations(files.map((file) => fileTelemetrySource(file.fsPath)), {
            maxRecordsPerFile: config.get<number>("maxObservationsPerFile", 1000),
            relatedThreshold: config.get<number>("relatedShapeThreshold", 0.8),
        }, token, (count) => progress.report({ message: vscode.l10n.t("{0} records processed", count) }));
        checkCancellation(token);
        return result;
    });
    return writeDoProfile(context, workspace, files.length > 1 ? "sample-set" : profileStem(files[0]), profile);
}

export async function importDoProfile(context: Context, input?: vscode.Uri[]): Promise<vscode.Uri | undefined> {
    const files = input || await vscode.window.showOpenDialog({
        title: vscode.l10n.t("Import the four DO profile tables"), openLabel: vscode.l10n.t("Import profile"),
        canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "Kusto JSON / CSV": ["json", "csv"] },
    });
    if (!files?.length) { return; }
    if (files.length > 4) { throw new Error("Select one combined DO profile export or up to four table files."); }
    const workspace = await chooseWorkspace(files[0]);
    if (!workspace) { return; }
    const exports: { name: string; text: string }[] = [];
    for (const uri of files) {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.size > 20 * 1024 * 1024) { throw new Error("A DO profile table export exceeds the 20 MiB import limit."); }
        exports.push({ name: uri.path.split("/").pop(), text: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8") });
    }
    const profile = (await doProfileCodec(context)).importTables(exports,
        vscode.workspace.getConfiguration(configurationSection, workspace.uri).get<number>("relatedShapeThreshold", 0.8));
    return writeDoProfile(context, workspace, "imported-profile", profile);
}

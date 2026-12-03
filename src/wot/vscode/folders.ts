// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as path from "path";
import * as vscode from "vscode";

export const configurationSection = "azure-iot-toolkit.wot";

export function configuredFolder(
    workspace: vscode.WorkspaceFolder, setting: "modelsFolder" | "samplesFolder" | "summariesFolder",
): vscode.Uri {
    const defaults = { modelsFolder: "wot/models", samplesFolder: "wot/samples", summariesFolder: "wot/summaries" };
    const fallback = defaults[setting];
    const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
    const relative = config.get<string>(setting, fallback);
    if (!relative.trim() || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) ||
        relative.split(/[\\/]/).some((part) => part === "..") || /^[a-z][a-z0-9+.-]*:/i.test(relative)) {
        throw new Error(`WoT ${setting} must be a non-empty workspace-relative path without "..".`);
    }
    return vscode.Uri.joinPath(workspace.uri, ...relative.split(/[\\/]/));
}

const folderSettings = [["samplesFolder", "samples"], ["summariesFolder", "summaries"], ["modelsFolder", "models"]] as const;

/**
 * The folder the developer right-clicked to hold the Thing Model folders, or undefined for the configured layout
 * (no folder given, a file, or the workspace root). Clicking one of the configured folders means its parent.
 */
async function clickedFolder(workspace: vscode.WorkspaceFolder, uri?: vscode.Uri): Promise<vscode.Uri | undefined> {
    if (!uri || uri.scheme !== workspace.uri.scheme) { return undefined; }
    try {
        if (!((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) { return undefined; }
    } catch { return undefined; }
    const configured = folderSettings.map(([setting]) => configuredFolder(workspace, setting).path);
    const folder = configured.includes(uri.path) ? uri.with({ path: path.posix.dirname(uri.path) }) : uri;
    const relative = path.posix.relative(workspace.uri.path, folder.path);
    return relative && !relative.startsWith("..") && !path.posix.isAbsolute(relative) ? folder : undefined;
}

export async function createWotFolders(
    uri?: vscode.Uri,
    confirmIgnore: () => Promise<boolean> = async () => {
        const answer = await vscode.window.showInformationMessage(
            vscode.l10n.t("Telemetry samples may contain customer data. Add the samples folder to this workspace folder's .gitignore?"),
            vscode.l10n.t("Add to .gitignore"), vscode.l10n.t("Not now"));
        return answer === vscode.l10n.t("Add to .gitignore");
    },
): Promise<void> {
    const workspace = await chooseWorkspace(uri);
    if (!workspace) {
        return;
    }
    // Right-clicking a folder puts samples, summaries and models inside it; the settings point the other commands there.
    const base = await clickedFolder(workspace, uri);
    if (base) {
        const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
        const relative = path.posix.relative(workspace.uri.path, base.path);
        for (const [setting, name] of folderSettings) {
            if (config.get<string>(setting) !== `${relative}/${name}`) {
                await config.update(setting, `${relative}/${name}`, vscode.ConfigurationTarget.WorkspaceFolder);
            }
        }
    }
    const samples = configuredFolder(workspace, "samplesFolder");
    const summaries = configuredFolder(workspace, "summariesFolder");
    const models = configuredFolder(workspace, "modelsFolder");
    for (const folder of [samples, summaries, models]) {
        await vscode.workspace.fs.createDirectory(folder);
    }
    const readme = vscode.Uri.joinPath(samples, "README.md");
    try {
        await vscode.workspace.fs.stat(readme);
    } catch (error) {
        if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
            throw error;
        }
        await vscode.workspace.fs.writeFile(readme, Buffer.from(
            "# WoT DO Observation samples\n\n" +
            "Export selected rows from the Eventhouse table written by the Fabric accelerator.\n" +
            "Use CSV exports (for example Fabric Eventhouse data,headers,user_headers columns), JSON arrays or JSON Lines (.jsonl/.ndjson).\n" +
            "Records are Eventhouse { data, headers, user_headers } rows or bare DO Observations.\n" +
            "Raw IoT Hub { headers, payload } exports are a fallback. No new direct IoT Hub, ADR, DPS or AIO access is performed.\n" +
            "DO entity_id identifies a device; lifecycle data comes from properties.reported/desired; measurement data comes from payload.value.\n" +
            "The component subject header is retained as structural context; other headers and Eventstream columns are dropped.\n" +
            "Dollar-prefixed twin metadata and __t component markers never become data fields.\n" +
            "Samples and summaries may contain customer data. Do not commit or share them without review.\n" +
            "Run Azure IoT Hub: Import Device Data Samples (or right-click a sample). Use Azure IoT Hub: Import Device Data Summary for five Kusto CSV/JSON tables plus optional fieldDynamics.\n" +
            "Up to 100 observations are kept per device, data kind and component (whole files are read). Fewer than 100 observations is flagged. Partial twin patches are combined per device.\n" +
            "Review *.data-summary.json (including optional instructions for Copilot), then generate deterministic or Copilot drafts.\n" +
            "Copilot receives the summary only after confirmation. Full ADR entity IDs are never sent.\n" +
            "Components generate separate linked Thing Models. Existing type IDs require confirmation of a usable model.\n" +
            "Draft models are local working files, not immutable registry/assignment exports. Edit them in the code editor;\n" +
            "Copilot guesses and suggestions show as hints with quick fixes (notes live in .wot/review).\n"));
    }
    if (await confirmIgnore()) {
        const relative = path.posix.relative(workspace.uri.path, samples.path);
        if (!relative || relative.startsWith("../")) {
            throw new Error("The samples folder must be a child folder to add it to .gitignore.");
        }
        const pattern = "/" + relative.replace(/[\\*?[\]#! ]/g, "\\$&") + "/";
        const ignoreUri = vscode.Uri.joinPath(workspace.uri, ".gitignore");
        let content = "";
        try {
            content = Buffer.from(await vscode.workspace.fs.readFile(ignoreUri)).toString("utf8");
        } catch (error) {
            if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
                throw error;
            }
        }
        if (!content.split(/\r?\n/).includes(pattern)) {
            const newline = content.includes("\r\n") ? "\r\n" : "\n";
            await vscode.workspace.fs.writeFile(ignoreUri, Buffer.from(
                content + (content && !content.endsWith("\n") ? newline : "") + pattern + newline));
        }
    }
    await vscode.commands.executeCommand("revealInExplorer", samples);
}

export async function chooseWorkspace(uri?: vscode.Uri): Promise<vscode.WorkspaceFolder | undefined> {
    const containing = uri && vscode.workspace.getWorkspaceFolder(uri);
    if (containing) {
        return containing;
    }
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) {
        throw new Error("Open a workspace folder to use WoT authoring.");
    }
    return folders.length === 1 ? folders[0] : vscode.window.showWorkspaceFolderPick();
}

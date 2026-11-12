// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as path from "path";
import * as vscode from "vscode";

export const configurationSection = "azure-iot-toolkit.wot";

export function configuredFolder(
    workspace: vscode.WorkspaceFolder, setting: "schemaFolder" | "modelFolder" | "modelsFolder" | "samplesFolder" | "profilesFolder",
): vscode.Uri {
    const defaults = { schemaFolder: "wot/schemas", modelFolder: "wot/models", modelsFolder: "wot/models",
        samplesFolder: "wot/samples", profilesFolder: "wot/profiles" };
    const fallback = defaults[setting];
    const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
    const models = config.inspect<string>("modelsFolder");
    const explicitModels = models?.workspaceFolderValue ?? models?.workspaceValue ?? models?.globalValue;
    const relative = setting === "modelFolder" || setting === "modelsFolder" ? explicitModels ?? config.get<string>("modelFolder", fallback) :
        config.get<string>(setting, fallback);
    if (!relative.trim() || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) ||
        relative.split(/[\\/]/).some((part) => part === "..") || /^[a-z][a-z0-9+.-]*:/i.test(relative)) {
        throw new Error(`WoT ${setting} must be a non-empty workspace-relative path without "..".`);
    }
    return vscode.Uri.joinPath(workspace.uri, ...relative.split(/[\\/]/));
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
    const samples = configuredFolder(workspace, "samplesFolder");
    const profiles = configuredFolder(workspace, "profilesFolder");
    const models = configuredFolder(workspace, "modelFolder");
    for (const folder of [samples, profiles, models]) {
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
            "Use JSON arrays or JSON Lines (.jsonl/.ndjson): Eventhouse { data, headers, user_headers } rows or bare DO Observations.\n" +
            "Raw IoT Hub { headers, payload } exports are a fallback. No new direct IoT Hub, ADR, DPS or AIO access is performed.\n" +
            "DO entity_id identifies a device; lifecycle data comes from properties.reported/desired; measurement data comes from payload.value.\n" +
            "Headers, Eventstream columns, dollar-prefixed twin metadata and __t component markers never become data fields.\n" +
            "Samples and profiles may contain customer data. Do not commit or share them without review.\n" +
            "Run WoT: Import Samples (or right-click a sample). Use WoT: Import Profile for the four Kusto CSV/JSON result tables.\n" +
            "Default cap: 1000 records per file. Fewer than 100 observations is flagged. Partial twin patches are combined per device.\n" +
            "Review the saved *.do-profile.json tables and local warnings. Generation/assignment are deferred until after P2 review.\n"));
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

export async function createSchemaFolder(uri?: vscode.Uri): Promise<void> {
    const workspace = await chooseWorkspace(uri);
    if (!workspace) {
        return;
    }
    const schema = configuredFolder(workspace, "schemaFolder");
    const models = configuredFolder(workspace, "modelFolder");
    await vscode.workspace.fs.createDirectory(schema);
    await vscode.workspace.fs.createDirectory(models);
    const readme = vscode.Uri.joinPath(schema, "README.md");
    try {
        await vscode.workspace.fs.stat(readme);
    } catch (error) {
        if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
            throw error;
        }
        await vscode.workspace.fs.writeFile(readme, Buffer.from(
            "# WoT JSON Schemas\n\nSave device-data JSON Schemas (draft-07 or 2020-12) here.\n" +
            "Use Generate Thing Model using Copilot or Generate Thing Model (without Copilot).\n" +
            "Only explicit Copilot generation sends schema content to Copilot.\n"));
    }
    await vscode.commands.executeCommand("revealInExplorer", schema);
}

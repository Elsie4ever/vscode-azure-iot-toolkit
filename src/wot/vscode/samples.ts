// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { configurationSection, configuredFolder } from "./folders";
import { reportCommandError } from "./common";
import { importSamplesCommand } from "./doImport";

type SampleAnswer = "review" | "notNow" | "never" | undefined;

export function sampleWorkspace(uri: vscode.Uri): vscode.WorkspaceFolder | undefined {
    const workspace = vscode.workspace.getWorkspaceFolder(uri);
    if (!workspace || !/\.(csv|json|jsonl|ndjson)$/i.test(uri.path) || /\.(?:data-summary|tm|tm\.review)\.json$/i.test(uri.path)) {
        return;
    }
    const folder = configuredFolder(workspace, "samplesFolder");
    const normalize = (value: string) => process.platform === "win32" && uri.scheme === "file" ? value.toLowerCase() : value;
    return uri.scheme === folder.scheme && uri.authority === folder.authority &&
        normalize(uri.path).startsWith(normalize(folder.path).replace(/\/$/, "") + "/") ? workspace : undefined;
}

async function promptSample(): Promise<SampleAnswer> {
    const review = vscode.l10n.t("Import");
    const never = vscode.l10n.t("Don't ask again");
    const answer = await vscode.window.showInformationMessage(vscode.l10n.t("Import and summarize these DO Observation samples locally?"),
        review, vscode.l10n.t("Not now"), never);
    return answer === review ? "review" : answer === never ? "never" : answer ? "notNow" : undefined;
}

export class SampleEntries implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    private readonly watchers: vscode.Disposable[] = [];
    private readonly files = new Set<string>();
    private readonly pending = new Set<string>();
    private generation = 0;

    constructor(
        private readonly context: Pick<vscode.ExtensionContext, "workspaceState">,
        private readonly prompt: () => Promise<SampleAnswer> = promptSample,
    ) {
        this.disposables.push(vscode.workspace.onDidSaveTextDocument((document) => {
            void this.inspect(document.uri, true).catch(reportCommandError);
        }), vscode.workspace.onDidChangeWorkspaceFolders(() => { void this.refresh().catch(reportCommandError); }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration(configurationSection)) {
                void this.refresh().catch(reportCommandError);
            }
        }));
    }

    public async refresh(): Promise<void> {
        const generation = ++this.generation;
        this.watchers.splice(0).forEach((watcher) => watcher.dispose());
        this.files.clear();
        for (const workspace of vscode.workspace.workspaceFolders || []) {
            const folder = configuredFolder(workspace, "samplesFolder");
            this.files.add(folder.fsPath);
            const pattern = new vscode.RelativePattern(folder, "**/*.{csv,json,jsonl,ndjson}");
            const watcher = vscode.workspace.createFileSystemWatcher(pattern);
            let ready = false;
            this.watchers.push(watcher, watcher.onDidCreate((uri) => { void this.inspect(uri, ready).catch(reportCommandError); }),
                watcher.onDidDelete((uri) => { this.files.delete(uri.fsPath); void this.publish().catch(reportCommandError); }));
            for (const uri of await vscode.workspace.findFiles(pattern)) {
                if (generation !== this.generation) {
                    return;
                }
                await this.inspect(uri, false);
            }
            ready = true;
        }
        await this.publish();
    }

    private async publish(): Promise<void> {
        await vscode.commands.executeCommand("setContext", "azure-iot-toolkit.wot.sampleFiles", [...this.files]);
    }

    public async inspect(uri: vscode.Uri, offer: boolean): Promise<void> {
        if (!sampleWorkspace(uri)) {
            return;
        }
        this.files.add(uri.fsPath);
        await this.publish();
        const config = vscode.workspace.getConfiguration(configurationSection, uri);
        const identity = process.platform === "win32" && uri.scheme === "file" ? uri.toString().toLowerCase() : uri.toString();
        const key = `wot.samplePrompt:${identity}`;
        if (!offer || !config.get<boolean>("promptOnNewSample", true) || this.context.workspaceState.get(key) || this.pending.has(key)) {
            return;
        }
        this.pending.add(key);
        try {
            await this.context.workspaceState.update(key, "shown");
            const answer = await this.prompt();
            if (answer === "never") {
                await config.update("promptOnNewSample", false,
                    vscode.workspace.workspaceFile ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
            } else if (answer === "review") {
                await vscode.commands.executeCommand(importSamplesCommand, uri);
            }
        } finally {
            this.pending.delete(key);
        }
    }

    public dispose(): void {
        ++this.generation;
        this.watchers.splice(0).forEach((watcher) => watcher.dispose());
        this.disposables.forEach((disposable) => disposable.dispose());
    }
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { randomBytes } from "crypto";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import * as path from "path";
import * as vscode from "vscode";
import { jsonPath } from "../core/ai/review";
import { buildModelPreview, componentLinks, PreviewInput } from "../core/preview";
import { ModelValidator } from "../core/validate";
import { loadValidator } from "./common";
import { notesFor } from "./modelHints";

type Context = Pick<vscode.ExtensionContext, "extensionUri" | "subscriptions">;
export const previewModelCommand = "azure-iot-toolkit.wot.previewModel";
export const modelPreviewViewType = "azure-iot-toolkit.wot.modelPreview";

const isModelFile = (uri: vscode.Uri): boolean => /\.tm\.json$/i.test(uri.path);
const sameFile = (left: vscode.Uri, right: vscode.Uri): boolean => process.platform === "win32" && left.scheme === "file" && right.scheme === "file" ?
    left.fsPath.toLowerCase() === right.fsPath.toLowerCase() : left.toString() === right.toString();

async function readText(uri: vscode.Uri): Promise<string | undefined> {
    const open = vscode.workspace.textDocuments.find((document) => sameFile(document.uri, uri));
    if (open) { return open.getText(); }
    try { return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"); } catch { return undefined; }
}

/** The device type's main model for any of its files: from the review notes, its own links, or a sibling that links it. */
export async function mainModelFor(uri: vscode.Uri): Promise<vscode.Uri> {
    const found = await notesFor(uri);
    const workspace = vscode.workspace.getWorkspaceFolder(uri);
    if (found && workspace) { return vscode.Uri.joinPath(workspace.uri, found.notes.modelsFolder, found.notes.deviceType.recommendation.mainModelFile); }
    if (componentLinks(await readText(uri)).length) { return uri; }
    const folder = vscode.Uri.joinPath(uri, "..");
    const name = path.posix.basename(uri.path);
    try {
        for (const [entry, type] of await vscode.workspace.fs.readDirectory(folder)) {
            if (type !== vscode.FileType.File || !/\.tm\.json$/i.test(entry) || entry === name) { continue; }
            const sibling = vscode.Uri.joinPath(folder, entry);
            if (componentLinks(await readText(sibling)).some((link) => link.file === name)) { return sibling; }
        }
    } catch { /* an unreadable folder leaves the file as its own main model */ }
    return uri;
}

/** Selects a property's name in its model file, in the editor group that shows it or another group than the preview's. */
export async function revealPointer(uri: vscode.Uri, pointer: string, previewColumn?: vscode.ViewColumn): Promise<vscode.TextEditor> {
    const document = await vscode.workspace.openTextDocument(uri);
    const visible = vscode.window.visibleTextEditors.find((editor) => sameFile(editor.document.uri, uri) && editor.viewColumn !== previewColumn);
    const column = visible?.viewColumn ?? (previewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One);
    const editor = await vscode.window.showTextDocument(document, { viewColumn: column, preserveFocus: false, preview: false });
    const tree = parseTree(document.getText());
    const node = tree && findNodeAtLocation(tree, jsonPath(pointer));
    const key = node?.parent?.type === "property" ? node.parent.children[0] : node;
    if (key) {
        const range = new vscode.Range(document.positionAt(key.offset), document.positionAt(key.offset + key.length));
        editor.selection = new vscode.Selection(range.start, range.end);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    return editor;
}

class Preview implements vscode.Disposable {
    private files: vscode.Uri[] = [];
    private timer: NodeJS.Timeout | undefined;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(readonly main: vscode.Uri, readonly panel: vscode.WebviewPanel, private readonly validator: () => Promise<ModelValidator>) {
        this.disposables.push(panel.webview.onDidReceiveMessage((message: unknown) => this.receive(message)));
    }

    covers(uri: vscode.Uri): boolean {
        return sameFile(uri, this.main) || this.files.some((file) => sameFile(file, uri));
    }

    schedule(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = undefined; void this.update(); }, 250);
    }

    async update(): Promise<void> {
        const mainText = await readText(this.main);
        const folder = vscode.Uri.joinPath(this.main, "..");
        const links = componentLinks(mainText);
        const components: PreviewInput[] = await Promise.all(links.map(async (link) => ({ file: link.file, text: await readText(vscode.Uri.joinPath(folder, link.file)) })));
        this.files = [this.main, ...links.map((link) => vscode.Uri.joinPath(folder, link.file))];
        const notes = (await notesFor(this.main))?.notes;
        const preview = buildModelPreview({ file: path.posix.basename(this.main.path), text: mainText }, components, notes, await this.validator());
        this.panel.title = vscode.l10n.t("Preview {0}", preview.models[0].title);
        await this.panel.webview.postMessage({ type: "preview", preview });
    }

    private receive(message: unknown): void {
        if (typeof message !== "object" || message === null) { return; }
        const { type, file, pointer } = message as { type?: unknown; file?: unknown; pointer?: unknown };
        if (type === "ready") { void this.update(); return; }
        if (type === "reveal" && typeof file === "string" && typeof pointer === "string" && pointer.startsWith("/properties/") && pointer.length < 2000) {
            const target = this.files.find((uri) => path.posix.basename(uri.path) === file);
            if (target) { void revealPointer(target, pointer, this.panel.viewColumn); }
        }
    }

    dispose(): void {
        clearTimeout(this.timer);
        this.disposables.forEach((item) => item.dispose());
    }
}

/**
 * A read-only preview of a device type's Thing Models beside the JSON: the main model and its components as property
 * cards, grouped by where the data came from, with Copilot's confidence, open hints and validation problems.
 */
export class ModelPreviews implements vscode.Disposable {
    private readonly previews: Preview[] = [];
    private readonly disposables: vscode.Disposable[];
    private validator: Promise<ModelValidator> | undefined;

    constructor(private readonly context: Context) {
        const notes = vscode.workspace.createFileSystemWatcher("**/.wot/review/*.json");
        const models = vscode.workspace.createFileSystemWatcher("**/*.tm.json");
        const all = (): void => this.previews.forEach((preview) => preview.schedule());
        const touched = (uri: vscode.Uri): void => this.previews.filter((preview) => preview.covers(uri)).forEach((preview) => preview.schedule());
        this.disposables = [notes, models,
            notes.onDidCreate(all), notes.onDidChange(all), notes.onDidDelete(all),
            models.onDidCreate(touched), models.onDidChange(touched), models.onDidDelete(touched),
            vscode.workspace.onDidChangeTextDocument((event) => touched(event.document.uri)),
            vscode.commands.registerCommand(previewModelCommand, (uri?: vscode.Uri) => this.open(uri)),
        ];
    }

    /** Opens (or reveals) the preview of the device type that the given or active model file belongs to. */
    async open(uri?: vscode.Uri): Promise<vscode.WebviewPanel | undefined> {
        const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
        if (!target || !isModelFile(target)) {
            void vscode.window.showWarningMessage(vscode.l10n.t("Open a Thing Model (*.tm.json) file to preview it."));
            return undefined;
        }
        const main = await mainModelFor(target);
        const existing = this.previews.find((preview) => sameFile(preview.main, main));
        if (existing) { existing.panel.reveal(vscode.ViewColumn.Beside, true); await existing.update(); return existing.panel; }
        const root = vscode.Uri.joinPath(this.context.extensionUri, "resources", "wot", "model-preview");
        const panel = vscode.window.createWebviewPanel(modelPreviewViewType, vscode.l10n.t("Preview {0}", path.posix.basename(main.path)),
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, localResourceRoots: [root] });
        panel.webview.html = previewHtml(panel.webview, root);
        const preview = new Preview(main, panel, () => this.validator ||= loadValidator(this.context));
        this.previews.push(preview);
        panel.onDidDispose(() => { preview.dispose(); this.previews.splice(this.previews.indexOf(preview), 1); });
        await preview.update();
        return panel;
    }

    dispose(): void {
        this.previews.forEach((preview) => { preview.dispose(); preview.panel.dispose(); });
        this.disposables.forEach((item) => item.dispose());
    }
}

export function previewHtml(webview: vscode.Webview, root: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, "main.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, "preview.css"));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}"><title>Thing Model preview</title></head>
<body><div id="app"><p class="hint">Loading the preview…</p></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { applyEdits, findNodeAtLocation, modify, Node, parseTree } from "jsonc-parser";
import * as vscode from "vscode";
import { hintsFor, isReviewNotes, jsonPath, ReviewHint, ReviewNotes, suggestionEdits } from "../core/ai/review";
import { isObject } from "../core/detect";

export const resolveHintCommand = "azure-iot-toolkit.wot.resolveModelHint";

/** Hidden workspace folder for review notes, so the models folder contains only models. */
export function reviewFolder(workspace: vscode.WorkspaceFolder): vscode.Uri {
    return vscode.Uri.joinPath(workspace.uri, ".wot", "review");
}

function sameFile(left: vscode.Uri, right: vscode.Uri): boolean {
    return process.platform === "win32" && left.scheme === "file" && right.scheme === "file" ?
        left.fsPath.toLowerCase() === right.fsPath.toLowerCase() : left.toString() === right.toString();
}

export async function notesFor(model: vscode.Uri): Promise<{ uri: vscode.Uri; notes: ReviewNotes } | undefined> {
    const workspace = vscode.workspace.getWorkspaceFolder(model);
    if (!workspace) { return undefined; }
    const folder = reviewFolder(workspace);
    let entries: [string, vscode.FileType][];
    try { entries = await vscode.workspace.fs.readDirectory(folder); } catch { return undefined; }
    for (const [name, type] of entries) {
        if (type !== vscode.FileType.File || !name.endsWith(".json")) { continue; }
        const uri = vscode.Uri.joinPath(folder, name);
        try {
            const value: unknown = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
            if (isReviewNotes(value) && value.models.some((file) => sameFile(vscode.Uri.joinPath(workspace.uri, value.modelsFolder, file), model))) {
                return { uri, notes: value };
            }
        } catch { /* unreadable notes are ignored; the model stays editable */ }
    }
    return undefined;
}

/** A guess highlights its value; a suggestion highlights the property name. */
function hintRange(document: vscode.TextDocument, tree: Node | undefined, hint: ReviewHint): vscode.Range {
    const node = tree && findNodeAtLocation(tree, jsonPath(hint.pointer));
    const target = hint.kind === "suggestion" && node?.parent?.type === "property" ? node.parent.children[0] : node;
    const start = target?.offset ?? 0;
    return new vscode.Range(document.positionAt(start), document.positionAt(start + (target?.length ?? 1)));
}

interface HintData { notes: vscode.Uri; hint: ReviewHint; suggestion?: ReviewNotes["suggestions"][number]; }

/**
 * Shows review notes as information hints in model files: Copilot's guesses worth checking and suggestions (ranges,
 * allowed values, removals), with quick fixes to apply or dismiss them. Editing a guessed value clears its hint.
 */
export class ModelHints implements vscode.Disposable, vscode.CodeActionProvider {
    private readonly collection = vscode.languages.createDiagnosticCollection("wot-model-hints");
    private readonly data = new Map<string, HintData>();
    private readonly timers = new Map<string, NodeJS.Timeout>();
    private readonly disposables: vscode.Disposable[];

    constructor() {
        const watcher = vscode.workspace.createFileSystemWatcher("**/.wot/review/*.json");
        this.disposables = [
            this.collection, watcher,
            watcher.onDidCreate(() => this.refreshAll()), watcher.onDidChange(() => this.refreshAll()), watcher.onDidDelete(() => this.refreshAll()),
            vscode.workspace.onDidOpenTextDocument((document) => this.schedule(document)),
            vscode.workspace.onDidChangeTextDocument((event) => this.schedule(event.document)),
            vscode.workspace.onDidCloseTextDocument((document) => this.collection.delete(document.uri)),
            vscode.languages.registerCodeActionsProvider({ pattern: "**/*.tm.json" }, this, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
            vscode.commands.registerCommand(resolveHintCommand, (notes: vscode.Uri, kind: ReviewHint["kind"], index: number) => this.resolve(notes, kind, index)),
        ];
        this.refreshAll();
    }

    private key(uri: vscode.Uri, diagnostic: vscode.Diagnostic): string {
        return `${uri.toString()}#${diagnostic.range.start.line}:${diagnostic.range.start.character}#${diagnostic.message}`;
    }

    refreshAll(): void {
        for (const document of vscode.workspace.textDocuments) { void this.refresh(document); }
    }

    private schedule(document: vscode.TextDocument): void {
        if (!/\.tm\.json$/i.test(document.uri.path)) { return; }
        const id = document.uri.toString();
        clearTimeout(this.timers.get(id));
        this.timers.set(id, setTimeout(() => { this.timers.delete(id); void this.refresh(document); }, 200));
    }

    async refresh(document: vscode.TextDocument): Promise<void> {
        if (!/\.tm\.json$/i.test(document.uri.path) || document.isClosed) { return; }
        const found = await notesFor(document.uri);
        let model: unknown;
        try { model = JSON.parse(document.getText()); } catch { return; }
        if (!found || !isObject(model)) { this.collection.delete(document.uri); return; }
        const tree = parseTree(document.getText());
        const diagnostics = hintsFor(model, document.uri.path.split("/").pop(), found.notes).map((hint) => {
            const diagnostic = new vscode.Diagnostic(hintRange(document, tree, hint), hint.message, vscode.DiagnosticSeverity.Information);
            diagnostic.source = found.notes.source === "copilot" ? "Copilot" : "WoT";
            diagnostic.code = hint.kind === "guess" ? "wot.copilot.guess" : "wot.suggestion";
            this.data.set(this.key(document.uri, diagnostic), { notes: found.uri, hint,
                ...(hint.kind === "suggestion" ? { suggestion: found.notes.suggestions[hint.index] } : {}) });
            return diagnostic;
        });
        this.collection.set(document.uri, diagnostics);
    }

    provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of context.diagnostics) {
            const data = this.data.get(this.key(document.uri, diagnostic));
            if (!data) { continue; }
            const resolve = { title: "", command: resolveHintCommand, arguments: [data.notes, data.hint.kind, data.hint.index] };
            if (data.suggestion && data.hint.applyLabel) {
                const edits = suggestionEdits(data.suggestion);
                let text = document.getText();
                for (const edit of edits) {
                    text = applyEdits(text, modify(text, edit.path, edit.value, { formattingOptions: { insertSpaces: true, tabSize: 2,
                        eol: document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n" } }));
                }
                const apply = new vscode.CodeAction(data.hint.applyLabel, vscode.CodeActionKind.QuickFix);
                apply.edit = new vscode.WorkspaceEdit();
                apply.edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
                apply.command = resolve; apply.diagnostics = [diagnostic]; apply.isPreferred = true;
                actions.push(apply);
            }
            const dismiss = new vscode.CodeAction(data.hint.kind === "guess" ? "Keep this guess" : "Dismiss suggestion", vscode.CodeActionKind.QuickFix);
            dismiss.command = resolve; dismiss.diagnostics = [diagnostic];
            actions.push(dismiss);
        }
        return actions;
    }

    /** Removes a handled hint from the notes; the notes stay, because the model preview reads sources and confidence from them. */
    async resolve(uri: vscode.Uri, kind: ReviewHint["kind"], index: number): Promise<void> {
        let notes: unknown;
        try { notes = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8")); } catch { return; }
        if (!isReviewNotes(notes)) { return; }
        if (kind === "guess") { notes.interpretations.splice(index, 1); } else { notes.suggestions.splice(index, 1); }
        await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(notes, null, 2) + "\n"));
        this.refreshAll();
    }

    dispose(): void {
        this.timers.forEach((timer) => clearTimeout(timer));
        this.disposables.forEach((item) => item.dispose());
    }
}

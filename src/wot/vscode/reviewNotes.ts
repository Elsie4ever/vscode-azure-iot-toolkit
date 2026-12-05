// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { isReviewNotes, ReviewNotes } from "../core/ai/review";

/** Hidden workspace folder for review notes, so the models folder contains only models. */
export function reviewFolder(workspace: vscode.WorkspaceFolder): vscode.Uri {
    return vscode.Uri.joinPath(workspace.uri, ".wot", "review");
}

function sameFile(left: vscode.Uri, right: vscode.Uri): boolean {
    return process.platform === "win32" && left.scheme === "file" && right.scheme === "file" ?
        left.fsPath.toLowerCase() === right.fsPath.toLowerCase() : left.toString() === right.toString();
}

/** The review notes written with a model, if any. */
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

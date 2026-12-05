// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as path from "path";
import * as vscode from "vscode";
import { GenerationCancelled } from "../core/output";

export function summaryStem(uri: vscode.Uri): string {
    return path.posix.basename(uri.path).replace(/(?:\.data-summary)?\.(?:csv|json|jsonl|ndjson)$/i, "")
        .replace(/[^a-zA-Z0-9._-]/g, "-") || "samples";
}

export async function reportCommandError(error: unknown): Promise<void> {
    if (error instanceof GenerationCancelled || error instanceof vscode.CancellationError) { return; }
    await vscode.window.showErrorMessage(vscode.l10n.t("WoT: {0}", error instanceof Error ? error.message : String(error)));
}

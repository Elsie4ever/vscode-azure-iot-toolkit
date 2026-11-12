// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as assert from "assert";
import * as vscode from "vscode";
import { profileTelemetry } from "../../src/wot/core/profile/profile";

suite("WoT profile editor", () => {
    test("uses the bundled profile schema and clears version diagnostics after an unsaved fix", async function () {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        if (!workspace) {
            this.skip();
            return;
        }
        const uri = vscode.Uri.joinPath(workspace.uri, "offline-schema.profile.json");
        const profile = await profileTelemetry([{ name: "test.jsonl", async *records() { yield { temperature: 23 }; } }]);
        const text = JSON.stringify({ ...profile, version: 2 }, null, 2);
        const versionLine = text.split("\n").findIndex((line) => line.includes('"version":'));
        const versionColumn = text.split("\n")[versionLine].indexOf("2");

        async function waitFor(predicate: () => boolean): Promise<void> {
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
                if (predicate()) {
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            assert.fail(`Timed out waiting for profile diagnostics: ${JSON.stringify(vscode.languages.getDiagnostics(uri))}`);
        }

        try {
            await vscode.workspace.fs.writeFile(uri, Buffer.from(text));
            const document = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(document);
            await waitFor(() => vscode.languages.getDiagnostics(uri).some((diagnostic) =>
                diagnostic.severity === vscode.DiagnosticSeverity.Warning && diagnostic.range.start.line === versionLine &&
                diagnostic.message.includes("1")));
            const edit = new vscode.WorkspaceEdit();
            edit.replace(uri, new vscode.Range(versionLine, versionColumn, versionLine, versionColumn + 1), "1");
            assert.ok(await vscode.workspace.applyEdit(edit));
            await waitFor(() => vscode.languages.getDiagnostics(uri).length === 0);
            assert.ok(document.isDirty);
        } finally {
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
            await vscode.workspace.fs.delete(uri);
        }
    });
});

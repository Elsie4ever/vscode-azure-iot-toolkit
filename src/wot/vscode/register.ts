// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { createSchemaFolder, createWotFolders } from "./folders";
import { generateWithoutCopilot, loadValidator, reportCommandError } from "./generation";
import { generateWithCopilot } from "./copilot";
import { copilotCommand, SchemaEntries } from "./schemas";
import { ModelDiagnostics } from "./validation";
import { openReview, profileGenerateCommand, reviewCommand } from "./review";
import { generateProfile } from "./profileGeneration";
import { SampleEntries } from "./samples";
import { importDoProfile, importDoSamples, importProfileCommand, importSamplesCommand } from "./doImport";

export function registerWot(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.commands.registerCommand(importSamplesCommand, async (uri?: vscode.Uri) => {
            try { return await importDoSamples(context, uri); } catch (error) { await reportCommandError(error); }
        }),
        vscode.commands.registerCommand(importProfileCommand, async () => {
            try { return await importDoProfile(context); } catch (error) { await reportCommandError(error); }
        }));
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.createFolders", async (uri?: vscode.Uri) => {
        try {
            await createWotFolders(uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    const output = vscode.window.createOutputChannel("WoT Thing Models");
    const diagnostics = vscode.languages.createDiagnosticCollection("wot-generation");
    const entries = new SchemaEntries(context);
    const samples = new SampleEntries(context);
    context.subscriptions.push(output, diagnostics, entries, samples,
        vscode.workspace.onDidChangeTextDocument((event) => diagnostics.delete(event.document.uri)),
        vscode.workspace.onDidCloseTextDocument((document) => diagnostics.delete(document.uri)));
    void entries.refresh().catch(reportCommandError);
    void samples.refresh().catch(reportCommandError);
    context.subscriptions.push(vscode.commands.registerCommand(profileGenerateCommand, async (uri?: vscode.Uri, copilot?: boolean) => {
        try {
            await generateProfile(context, output, diagnostics, uri, copilot);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand(reviewCommand, async (uri?: vscode.Uri) => {
        try {
            await openReview(context, uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    void loadValidator(context).then((validate) => {
        context.subscriptions.push(new ModelDiagnostics(validate));
    }).catch(reportCommandError);
    context.subscriptions.push(vscode.commands.registerCommand(copilotCommand, async (uri?: vscode.Uri) => {
        try {
            await generateWithCopilot(context, output, diagnostics, uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.generate", async (uri?: vscode.Uri) => {
        try {
            await generateWithoutCopilot(context, output, uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.createSchemaFolder", async (uri?: vscode.Uri) => {
        try {
            await createSchemaFolder(uri);
        } catch (error) {
            await vscode.window.showErrorMessage(`WoT: ${error instanceof Error ? error.message : String(error)}`);
        }
    }));
}

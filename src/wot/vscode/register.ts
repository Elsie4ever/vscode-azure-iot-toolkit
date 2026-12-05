// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { createWotFolders } from "./folders";
import { reportCommandError } from "./common";
import { loadValidator } from "./schemas";
import { ModelDiagnostics } from "./validation";
import { generateDoModels } from "./doGeneration";
import { ModelHints } from "./modelHints";
import { ModelPreviews } from "./modelPreview";
import { SampleEntries } from "./samples";
import { importDataSummary, importDataSummaryCommand, importSamplesCommand } from "./doImport";
import { GetDataPanel } from "./getData";
import { registerDataSummaryEditor } from "./summaryEditor";

export function registerWot(context: vscode.ExtensionContext): void {
    context.subscriptions.push(registerDataSummaryEditor(context), new ModelHints(), new ModelPreviews(context));
    context.subscriptions.push(
        vscode.commands.registerCommand(importSamplesCommand, async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
            try {
                // From the Explorer the selected files open in the Get device data page, already added; from the Command Palette the page opens empty.
                if (uri) {
                    const files = uris?.length ? uris : [uri];
                    const panel = await GetDataPanel.show(context, vscode.workspace.getWorkspaceFolder(files[0]));
                    await panel?.addFiles(files);
                    return;
                }
                await GetDataPanel.show(context);
            } catch (error) { await reportCommandError(error); }
        }),
        vscode.commands.registerCommand(importDataSummaryCommand, async () => {
            try { return await importDataSummary(context); } catch (error) { await reportCommandError(error); }
        }));
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.createFolders", async (uri?: vscode.Uri) => {
        try {
            await createWotFolders(uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    const samples = new SampleEntries(context);
    context.subscriptions.push(samples);
    void samples.refresh().catch(reportCommandError);
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.generateModels", async (uri?: vscode.Uri) => {
        try {
            return await generateDoModels(context, uri);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
    void loadValidator(context).then((validate) => {
        context.subscriptions.push(new ModelDiagnostics(validate));
    }).catch(reportCommandError);
    context.subscriptions.push(vscode.commands.registerCommand("azure-iot-toolkit.wot.generateModelsWithCopilot", async (uri?: vscode.Uri) => {
        try {
            return await generateDoModels(context, uri, true);
        } catch (error) {
            await reportCommandError(error);
        }
    }));
}

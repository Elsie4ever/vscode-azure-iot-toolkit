// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as path from "path";
import * as vscode from "vscode";
import { instructionsMaxLength } from "../core/summary/decisions";
import { buildDoPrompt, DoReply, generateDoReply, GenerationContext, PromptSource, RequestFailure } from "../core/ai/doGeneration";
import { createReviewNotes } from "../core/ai/review";
import { DataSummary } from "../core/summary/model";
import { Cancellation, checkCancellation, GenerationCancelled } from "../core/output";
import { chooseWorkspace, configurationSection, configuredFolder } from "./folders";
import { reviewFolder } from "./reviewNotes";
import { dataSummaryCodec, loadValidator } from "./schemas";

type Context = Pick<vscode.ExtensionContext, "extensionUri" | "subscriptions">;
export interface GenerationOptions {
    request?: (prompt: string, token: Cancellation) => Promise<string>;
    /** Skips the input box; used by tests and callers that already collected instructions. */
    instructions?: string;
    confirm?: () => Promise<boolean>;
    showReview?: boolean;
    /** Asked when the models folder already has drafts with the same names; true saves to `next` (default: a modal). */
    useNewFolder?: (existing: vscode.Uri, next: vscode.Uri) => Promise<boolean>;
}
export interface GenerationFiles {
    models: vscode.Uri[]; mainModels: vscode.Uri[]; notes: vscode.Uri[]; source: "copilot" | "deterministic"; attempts: number; failures: string[];
    /** Where the models were saved; `newFolder` is true when earlier drafts kept the configured folder. */
    folder: vscode.Uri; newFolder: boolean;
    /** Fields Copilot described, out of all summary fields (set by generateDoModels). */
    described?: number; fields?: number;
}

async function generationInput(context: Context, input?: vscode.Uri) {
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    let uri = input || vscode.window.activeTextEditor?.document.uri ||
        (activeTab instanceof vscode.TabInputCustom || activeTab instanceof vscode.TabInputText ? activeTab.uri : undefined);
    if (!uri || !/\.data-summary\.json$/i.test(uri.path)) {
        uri = (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { "device data summary JSON": ["json"] },
            openLabel: vscode.l10n.t("Select device data summary") }))?.[0];
    }
    if (!uri) { return; }
    const workspace = await chooseWorkspace(uri);
    if (!workspace) { return; }
    if ((await vscode.workspace.fs.stat(uri)).size > 20 * 1024 * 1024) { throw new Error("The device data summary exceeds the generation input limit."); }
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.getText().length > 20 * 1024 * 1024) { throw new Error("The device data summary exceeds the generation input limit."); }
    const summary: DataSummary = (await dataSummaryCodec(context)).parse(document.getText());
    if (!summary.entityShapes.length) { throw new Error("The summary has no device shapes to model. Import additional observations."); }
    const config = vscode.workspace.getConfiguration(configurationSection, workspace.uri);
    const developer: GenerationContext = {
        org: config.get<string>("organization", "example"), confirmedTypes: config.get<string[]>("confirmedTypes", []),
        instructions: "", includeDeviceNames: config.get<boolean>("includeDeviceNames", false),
    };
    return { workspace, summary, developer, config };
}

async function promptSource(context: Context): Promise<PromptSource> {
    const prompts = vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "prompts");
    const read = async (...path: string[]): Promise<string> =>
        Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(prompts, ...path))).toString("utf8");
    const [template, notes, example] = await Promise.all([read("generate.prompt.md"),
        read("reference", "fabric-example.notes.md"), read("reference", "fabric-example.data-summary.json")]);
    return { template, reference: { notes, summary: (await dataSummaryCodec(context)).parse(example) } };
}

export function instructionError(value: string): string | undefined {
    if (value.length > instructionsMaxLength) { return vscode.l10n.t("Keep instructions under {0} characters.", instructionsMaxLength); }
    if (/urn:azureiot:adr:/i.test(value)) { return vscode.l10n.t("Remove full device IDs (urn:azureiot:adr:...) from the instructions."); }
    return undefined;
}

async function confirmSharing(includeDeviceNames: boolean): Promise<boolean> {
    const send = vscode.l10n.t("Send");
    const detail = includeDeviceNames
        ? vscode.l10n.t("It includes field names, statistics, up to 5 sample values per field and short device names, but no full device IDs. " +
            "Sample values of Identity and Metadata fields (such as serialNumber or customer) are not sent.")
        : vscode.l10n.t("It includes field names, statistics and up to 5 sample values per field, but no device IDs. " +
            "Sample values of Identity and Metadata fields (such as serialNumber or customer) are not sent.");
    return await vscode.window.showWarningMessage(vscode.l10n.t("Send the device data summary to Copilot?"),
        { modal: true, detail }, send) === send;
}

/** Each part's answer is short; a request that runs this long is stuck, so it is stopped and the rest keep rule-based text. */
const requestTimeoutMs = 3 * 60 * 1000;

function requestFailure(error: unknown): RequestFailure {
    if (error instanceof vscode.LanguageModelError) {
        if (error.code === "NoPermissions") {
            return new RequestFailure(vscode.l10n.t("Permission to use Copilot language models was not granted to this extension."));
        }
        if (error.code === "Blocked") {
            return new RequestFailure(vscode.l10n.t("Copilot declined the request, for example because a usage or rate limit was reached."));
        }
        if (error.code === "NotFound") { return new RequestFailure(vscode.l10n.t("The selected Copilot model is no longer available.")); }
    }
    return new RequestFailure(vscode.l10n.t("Copilot could not complete the request."));
}

async function copilotRequest(token: vscode.CancellationToken, report: (received: number) => void): Promise<GenerationOptions["request"]> {
    if (!vscode.lm?.selectChatModels) { return; }
    const models = await vscode.lm.selectChatModels({ vendor: "copilot" });
    if (!models.length) { return; }
    const model = models.length === 1 ? models[0] : (await vscode.window.showQuickPick(
        models.map((entry) => ({ label: entry.name, model: entry })),
        { placeHolder: vscode.l10n.t("Choose a Copilot model for these drafts") }))?.model;
    if (!model) { throw new GenerationCancelled(); }
    return async (text) => {
        const message = vscode.LanguageModelChatMessage.User(text);
        if (await model.countTokens(message, token) > model.maxInputTokens) {
            throw new RequestFailure(vscode.l10n.t("The device data summary is too large for {0}, even when sent in parts.", model.name));
        }
        const source = new vscode.CancellationTokenSource();
        const forward = token.onCancellationRequested(() => source.cancel());
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; source.cancel(); }, requestTimeoutMs);
        try {
            const response = await model.sendRequest([message], {}, source.token);
            let result = "";
            for await (const chunk of response.text) {
                if (source.token.isCancellationRequested) { break; }
                result += chunk;
                report(result.length);
                if (result.length > 1024 * 1024) { throw new RequestFailure(vscode.l10n.t("Copilot's answer exceeded the local size limit.")); }
            }
            checkCancellation(token);
            if (timedOut) { throw new RequestFailure(vscode.l10n.t("Copilot did not answer within {0} minutes.", requestTimeoutMs / 60000)); }
            return result;
        } catch (error) {
            if (token.isCancellationRequested || error instanceof GenerationCancelled) { throw new GenerationCancelled(); }
            if (timedOut) { throw new RequestFailure(vscode.l10n.t("Copilot did not answer within {0} minutes.", requestTimeoutMs / 60000)); }
            throw error instanceof RequestFailure ? error : requestFailure(error);
        } finally {
            clearTimeout(timer);
            forward.dispose();
            source.dispose();
        }
    };
}

async function exists(uri: vscode.Uri): Promise<boolean> {
    try { await vscode.workspace.fs.stat(uri); return true; }
    catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") { return false; }
        throw error;
    }
}

async function askNewFolder(existing: vscode.Uri, next: vscode.Uri): Promise<boolean> {
    const save = vscode.l10n.t("Save to {0}", path.posix.basename(next.path));
    return await vscode.window.showWarningMessage(
        vscode.l10n.t("Thing Models from an earlier generation are already in {0}.", path.posix.basename(existing.path)),
        { modal: true, detail: vscode.l10n.t("Each generation starts fresh from the device data summary and does not merge with earlier drafts or your edits. " +
            "Save the new drafts to a new folder, {0}, so the earlier ones stay as they are?", path.posix.basename(next.path)) }, save) === save;
}

/**
 * The configured models folder, or a new sibling folder (models-2, models-3, …) when it already has drafts with the same
 * names: generation never overwrites or merges earlier drafts.
 */
async function draftFolder(folder: vscode.Uri, files: string[], useNewFolder: GenerationOptions["useNewFolder"]): Promise<vscode.Uri> {
    let taken = false;
    for (const file of files) { if (await exists(vscode.Uri.joinPath(folder, file))) { taken = true; break; } }
    if (!taken) { return folder; }
    const parent = path.posix.dirname(folder.path), base = path.posix.basename(folder.path);
    let index = 2, next: vscode.Uri;
    do { next = folder.with({ path: path.posix.join(parent, `${base}-${index++}`) }); } while (await exists(next));
    if (!await (useNewFolder || askNewFolder)(folder, next)) { throw new GenerationCancelled(); }
    return next;
}

export async function writeDraftBundle(
    workspace: vscode.WorkspaceFolder, reply: DoReply, source: GenerationFiles["source"],
    attempts: number, failures: string[], token: Cancellation, useNewFolder?: GenerationOptions["useNewFolder"],
): Promise<GenerationFiles> {
    const configured = configuredFolder(workspace, "modelsFolder");
    const notesFolder = reviewFolder(workspace);
    const entries = reply.models.map((model) => ({ file: model.file, text: JSON.stringify(model.thingModel, null, 2) + "\n" }));
    if (!entries.length) { throw new Error("No draft files were generated."); }
    if (new Set(entries.map((entry) => entry.file.toLowerCase())).size !== entries.length) { throw new Error("Draft output filenames must be unique."); }
    for (const entry of entries) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tm\.json$/.test(entry.file) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.file)) {
            throw new Error("A draft filename is not a safe model-folder filename.");
        }
    }
    const folder = await draftFolder(configured, entries.map((entry) => entry.file), useNewFolder);
    // Notes are named after the main model; drafts in a new folder get the folder name in front so earlier notes stay.
    const notes = createReviewNotes(reply, source, path.posix.relative(workspace.uri.path, folder.path)).map((entry) =>
        folder === configured ? entry : { ...entry, file: `${path.posix.basename(folder.path)}.${entry.file}` });
    checkCancellation(token);
    await vscode.workspace.fs.createDirectory(folder);
    const edit = new vscode.WorkspaceEdit();
    for (const entry of entries) {
        edit.createFile(vscode.Uri.joinPath(folder, entry.file), { overwrite: false, contents: Buffer.from(entry.text) });
    }
    if (!await vscode.workspace.applyEdit(edit)) { throw new Error("Could not save the complete draft bundle. Inspect the models folder before retrying."); }
    // Review notes live outside the models folder, so it only contains models.
    await vscode.workspace.fs.createDirectory(notesFolder);
    for (const entry of notes) {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(notesFolder, entry.file), Buffer.from(JSON.stringify(entry.notes, null, 2) + "\n"));
    }
    return { source, attempts, failures, folder, newFolder: folder !== configured,
        models: reply.models.map((model) => vscode.Uri.joinPath(folder, model.file)),
        mainModels: reply.models.filter((model) => model.role === "main").map((model) => vscode.Uri.joinPath(folder, model.file)),
        notes: notes.map((entry) => vscode.Uri.joinPath(notesFolder, entry.file)) };
}

export async function generateDoModels(
    context: Context, uri?: vscode.Uri, useCopilot = false, options: GenerationOptions = {},
): Promise<GenerationFiles | undefined> {
    const input = await generationInput(context, uri);
    if (!input) { return; }
    const validateModel = await loadValidator(context);
    const allowed = useCopilot && input.config.get<boolean>("ai.enabled", true) && vscode.workspace.isTrusted;
    if (useCopilot && !allowed) {
        void vscode.window.showWarningMessage(vscode.l10n.t("Copilot is disabled or the workspace is untrusted. Generating deterministic drafts instead."));
    }
    let prompt: PromptSource = { template: "" };
    if (allowed) {
        // Instructions for Copilot are written in the Device Data Summary editor and saved with the summary.
        const instructions = options.instructions ?? input.summary.decisions?.instructions ?? "";
        const problem = instructionError(instructions);
        if (problem) { throw new Error(problem); }
        input.developer.instructions = instructions;
        prompt = await promptSource(context);
        // Refuses device identifiers before asking for consent; the parts sent later are built from the same input.
        buildDoPrompt(prompt.template, input.summary, input.developer, prompt.reference);
        if (!await (options.confirm || (() => confirmSharing(input.developer.includeDeviceNames)))()) { throw new GenerationCancelled(); }
    }
    const generated = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Generate DO Thing Model drafts"), cancellable: true,
    }, async (progress, token) => {
        let stage = "";
        let shown = -1;
        const report = (message: string): void => { stage = message; shown = -1; progress.report({ message }); };
        const received = (characters: number): void => {
            const kilobytes = Math.floor(characters / 1024);
            if (kilobytes !== shown) { shown = kilobytes; progress.report({ message: vscode.l10n.t("{0} · {1} KB received", stage, kilobytes) }); }
        };
        let request = allowed ? options.request : undefined;
        if (allowed && !request) {
            report(vscode.l10n.t("Connecting to Copilot"));
            try { request = await copilotRequest(token, received); }
            catch (error) {
                if (error instanceof GenerationCancelled || error instanceof vscode.CancellationError || token.isCancellationRequested) {
                    throw new GenerationCancelled();
                }
                request = undefined;
            }
        }
        const result = await generateDoReply(input.summary, input.developer, validateModel, prompt, request, token, report);
        // Generating without Copilot never asked for it, so "Copilot is not available" is not a failure there.
        const failures = result.failures.filter((failure) => useCopilot || failure.code !== "copilot-unavailable").map((failure) =>
            failure.code !== "copilot-unavailable" ? failure.message
            : useCopilot && !allowed ? vscode.l10n.t("Copilot is disabled or the workspace is untrusted.")
            : vscode.l10n.t("No Copilot language model is available. Sign in to GitHub Copilot, or check that your plan includes Copilot Chat."));
        checkCancellation(token);
        report(vscode.l10n.t("Saving the models"));
        return { ...await writeDraftBundle(input.workspace, result.reply, result.source, result.attempts, failures, token, options.useNewFolder),
            described: result.described, fields: result.fields };
    });
    const notify = generated.failures.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const hints = generated.source === "copilot" ? vscode.l10n.t(" Copilot's guesses and suggestions appear as hints in the model files (see Problems).") : "";
    const note = (generated.failures.length ? " " + generated.failures[0] : "") +
        (generated.newFolder ? " " + vscode.l10n.t("Saved to {0}.", path.posix.basename(generated.folder.path)) : "");
    void notify(generated.source === "deterministic" && useCopilot
        ? vscode.l10n.t("Generated {0} Thing Models for {1} device types without Copilot.{2}", generated.models.length, generated.mainModels.length, note)
        : vscode.l10n.t("Generated {0} Thing Models for {1} device types{2}.{3}{4}", generated.models.length, generated.mainModels.length,
            generated.source === "copilot" ? vscode.l10n.t(" with Copilot") : "", note, hints));
    if (options.showReview !== false && generated.mainModels.length) {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(generated.mainModels[0]));
    }
    return generated;
}

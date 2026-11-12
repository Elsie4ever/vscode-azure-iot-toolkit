// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { randomBytes } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { isObject } from "../core/detect";
import { checkCancellation } from "../core/output";
import { TelemetryProfile } from "../core/profile/model";
import { profileTelemetry } from "../core/profile/profile";
import { GroupAssignment, regroupProfile, restoreReview } from "../core/profile/review";
import { createProfileCodec } from "../core/profile/serialization";
import { fileTelemetrySource } from "../core/telemetry/source";
import { chooseWorkspace, configuredFolder, configurationSection } from "./folders";
import { reportCommandError, schemaWorkspace } from "./generation";
import { configuredProfileOptions } from "./profileOptions";

export const reviewCommand = "azure-iot-toolkit.wot.reviewTelemetry";
export const profileGenerateCommand = "azure-iot-toolkit.wot.generateProfile";

export function profileStem(uri: vscode.Uri): string {
    return path.posix.basename(uri.path).replace(/(?:\.profile)?\.(?:json|jsonl|ndjson)$/i, "")
        .replace(/[^a-z0-9._-]/gi, "-").replace(/^\.+/, "") || "telemetry";
}

export async function loadProfileCodec(context: Pick<vscode.ExtensionContext, "extensionUri">): Promise<ReturnType<typeof createProfileCodec>> {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "telemetry-profile.schema.json"));
    return createProfileCodec(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

export async function readProfile(
    context: Pick<vscode.ExtensionContext, "extensionUri">, uri: vscode.Uri,
): Promise<TelemetryProfile> {
    const document = await vscode.workspace.openTextDocument(uri);
    return (await loadProfileCodec(context)).parse(document.getText());
}

export async function saveProfile(
    context: Pick<vscode.ExtensionContext, "extensionUri">, uri: vscode.Uri, profile: TelemetryProfile,
): Promise<boolean> {
    const text = (await loadProfileCodec(context)).serialize(profile);
    let existing: vscode.TextDocument | undefined;
    try {
        await vscode.workspace.fs.stat(uri);
        existing = await vscode.workspace.openTextDocument(uri);
    } catch (error) {
        if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
            throw error;
        }
    }
    if (existing && existing.getText() !== text) {
        const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Replace the existing telemetry profile, including any unsaved edits?"),
            { modal: true }, vscode.l10n.t("Replace"));
        if (!answer) {
            return false;
        }
    }
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
    const edit = new vscode.WorkspaceEdit();
    if (existing) {
        edit.replace(uri, new vscode.Range(existing.positionAt(0), existing.positionAt(existing.getText().length)), text);
    } else {
        edit.createFile(uri, { overwrite: false, contents: Buffer.from(text) });
    }
    if (!await vscode.workspace.applyEdit(edit) || !await (await vscode.workspace.openTextDocument(uri)).save()) {
        throw new Error("Could not save the telemetry profile.");
    }
    return true;
}

export async function profileSamples(
    uri: vscode.Uri, previous?: TelemetryProfile, configurationUri: vscode.Uri = uri,
): Promise<TelemetryProfile | undefined> {
    if (/\.do-profile\.json$/i.test(uri.path)) { throw new Error("DO profiles use the new import workflow, not legacy telemetry review."); }
    if (uri.scheme !== "file") {
        throw new Error("Streaming telemetry profiling currently requires local sample files.");
    }
    const stat = await vscode.workspace.fs.stat(uri);
    const files = stat.type & vscode.FileType.Directory
        ? await vscode.workspace.findFiles(new vscode.RelativePattern(uri, "**/*.{json,jsonl,ndjson}"), "**/*{.profile,.do-profile}.json")
        : [uri];
    files.sort((a, b) => a.toString().localeCompare(b.toString()));
    if (!files.length) {
        throw new Error("No JSON or JSON Lines telemetry files were found in the selected folder.");
    }
    return vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Profile telemetry locally"), cancellable: true,
    }, async (progress, token) => {
        const profile = await profileTelemetry(files.map((file) => fileTelemetrySource(file.fsPath)), configuredProfileOptions(configurationUri), token,
            (count) => progress.report({ message: vscode.l10n.t("{0} records processed", count) }));
        checkCancellation(token);
        return previous ? restoreReview(profile, previous) : profile;
    });
}

export function reviewHtml(webview: vscode.Webview, extension: vscode.Uri): string {
    const nonce = randomBytes(18).toString("hex");
    const root = vscode.Uri.joinPath(extension, "resources", "wot", "review");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, "review.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, "review.css"));
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${style}"><title>${vscode.l10n.t("Review telemetry")}</title></head>
<body><h1>${vscode.l10n.t("Review telemetry")}</h1>
<p>${vscode.l10n.t("Samples stay local. Profiles contain device IDs and observed values. Save your decisions before closing.")}</p>
<div id="actions"></div><p id="status" role="status" aria-live="polite"></p><main id="review"></main>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}

export async function openReview(
    context: Pick<vscode.ExtensionContext, "extensionUri" | "subscriptions">, uri?: vscode.Uri,
): Promise<vscode.WebviewPanel | undefined> {
    uri = uri || vscode.window.activeTextEditor?.document.uri;
    if (uri?.scheme === "untitled" || uri?.path.endsWith(".tm.json") ||
        (uri && !uri.path.endsWith(".profile.json") && schemaWorkspace(uri))) {
        uri = undefined;
    }
    if (uri && !/\.(json|jsonl|ndjson)$/i.test(uri.path) && !((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) {
        uri = undefined;
    }
    if (!uri) {
        uri = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: false,
            openLabel: vscode.l10n.t("Review telemetry") }))?.[0];
    }
    if (!uri) {
        return;
    }
    if (/\.do-profile\.json$/i.test(uri.path)) { throw new Error("Review DO profile tables directly. Legacy telemetry review does not support DO profiles."); }
    const workspace = await chooseWorkspace(uri);
    if (!workspace) {
        return;
    }
    const isProfile = uri.path.endsWith(".profile.json");
    const destination = isProfile ? uri : vscode.Uri.joinPath(configuredFolder(workspace, "profilesFolder"), `${profileStem(uri)}.profile.json`);
    let previous: TelemetryProfile | undefined;
    try {
        await vscode.workspace.fs.stat(destination);
        previous = await readProfile(context, destination);
    } catch (error) {
        if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
            throw error;
        }
    }
    let profile = isProfile ? previous : await profileSamples(uri, previous, workspace.uri);
    if (!profile) {
        return;
    }
    const codec = await loadProfileCodec(context);
    const panel = vscode.window.createWebviewPanel("wot.telemetryReview", vscode.l10n.t("WoT: Review telemetry"), vscode.ViewColumn.One, {
        enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "resources", "wot", "review")],
        retainContextWhenHidden: true,
    });
    const publish = () => panel.webview.postMessage({ type: "profile", profile, aiEnabled:
        vscode.workspace.isTrusted && vscode.workspace.getConfiguration(configurationSection, workspace.uri).get<boolean>("ai.enabled", true) });
    let busy = false;
    const listener = panel.webview.onDidReceiveMessage(async (message: unknown) => {
        let acquired = false;
        try {
            if (!isObject(message) || typeof message.type !== "string") {
                throw new Error("Invalid telemetry review message.");
            }
            if (message.type === "ready") {
                await publish();
                return;
            }
            if (busy) {
                throw new Error("A review operation is already running.");
            }
            busy = true;
            acquired = true;
            if (!["save", "regroup", "generate", "reprofile"].includes(message.type)) {
                throw new Error("Unknown telemetry review action.");
            }
            profile = codec.parse(JSON.stringify(message.profile));
            if (message.type === "regroup") {
                if (!Array.isArray(message.groups) || !message.groups.every((group) => isObject(group) &&
                    typeof group.name === "string" && Array.isArray(group.members) && group.members.every((member) => typeof member === "string"))) {
                    throw new Error("Invalid device-type assignments.");
                }
                const assignments: GroupAssignment[] = message.groups.map((group) => ({ name: group.name, members: group.members }));
                profile = regroupProfile(profile, assignments);
                await panel.webview.postMessage({ type: "status", message: vscode.l10n.t("Device types updated. Save the summary to retain these changes.") });
            } else if (message.type === "reprofile") {
                const sample = isProfile ? (await vscode.window.showOpenDialog({
                    canSelectFiles: true, canSelectFolders: true, canSelectMany: false, openLabel: vscode.l10n.t("Select telemetry samples"),
                }))?.[0] : uri;
                if (sample) {
                    profile = await profileSamples(sample, profile, workspace.uri) || profile;
                }
                await panel.webview.postMessage({ type: "status", message: sample ?
                    vscode.l10n.t("Samples re-profiled. Review and save the updated summary.") : vscode.l10n.t("Operation canceled.") });
            } else if (await saveProfile(context, destination, profile)) {
                if (message.type === "generate") {
                    if (typeof message.copilot !== "boolean") {
                        throw new Error("Choose a generation mode.");
                    }
                    await vscode.commands.executeCommand(profileGenerateCommand, destination, message.copilot);
                }
                await panel.webview.postMessage({ type: "status", message: vscode.l10n.t("Profile saved.") });
            } else {
                await panel.webview.postMessage({ type: "status", message: vscode.l10n.t("Save canceled. Changes remain in the review panel.") });
            }
            await publish();
        } catch (error) {
            await reportCommandError(error);
            await panel.webview.postMessage({ type: "status", message: vscode.l10n.t("Operation stopped. See the VS Code notification for details.") });
        } finally {
            if (acquired) {
                busy = false;
                await panel.webview.postMessage({ type: "idle" });
            }
        }
    });
    panel.onDidDispose(() => listener.dispose());
    panel.webview.html = reviewHtml(panel.webview, context.extensionUri);
    context.subscriptions.push(panel);
    return panel;
}

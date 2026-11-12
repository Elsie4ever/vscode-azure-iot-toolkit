// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { randomUUID } from "crypto";
import * as vscode from "vscode";
import { TelemetryClient } from "../../telemetryClient";
import { enrichModel, LanguageModel } from "../core/ai/enrich";
import { profilePromptVersion } from "../core/ai/prompt";
import { isObject } from "../core/detect";
import { convertProfileGroup, profileModelStem } from "../core/converter/profile";
import { checkCancellation, GenerationCancelled } from "../core/output";
import { ValidationIssue } from "../core/validate";
import { publishIssues, selectCopilot } from "./copilot";
import { chooseWorkspace, configurationSection } from "./folders";
import { loadValidator, writeAndOpenModel } from "./generation";
import { readProfile, reviewCommand } from "./review";

export async function generateProfile(
    context: Pick<vscode.ExtensionContext, "extensionUri">, output: vscode.OutputChannel,
    diagnostics: vscode.DiagnosticCollection, uri?: vscode.Uri, copilot?: boolean,
    select: (token: vscode.CancellationToken) => Promise<LanguageModel | undefined> = selectCopilot,
): Promise<void> {
    uri = uri || vscode.window.activeTextEditor?.document.uri;
    if (!uri?.path.endsWith(".profile.json")) {
        throw new Error("Select a reviewed *.profile.json file to generate Thing Models.");
    }
    const workspace = await chooseWorkspace(uri);
    if (!workspace) { return; }
    const profile = await readProfile(context, uri);
    const validate = await loadValidator(context);
    const names = new Set<string>();
    const conversions = profile.groups.map((group) => {
        const stem = profileModelStem(group.name);
        if (names.has(stem.toLowerCase())) {
            throw new Error("Device-type names produce duplicate model filenames. Rename the groups before generation.");
        }
        names.add(stem.toLowerCase());
        return { stem, conversion: convertProfileGroup(group, `urn:uuid:${randomUUID()}`, validate) };
    });
    const empty = conversions.filter((item) => !item.conversion).length;
    if (!conversions.some((item) => item.conversion)) {
        void vscode.window.showWarningMessage(vscode.l10n.t("No device data fields are selected. Review the telemetry profile before generating."),
            vscode.l10n.t("Return to review")).then((answer) => {
            if (answer) { return vscode.commands.executeCommand(reviewCommand, uri); }
        });
        return;
    }
    if (copilot === undefined) {
        const choices = [vscode.l10n.t("Generate without Copilot")];
        if (vscode.workspace.isTrusted && vscode.workspace.getConfiguration(configurationSection, workspace.uri).get<boolean>("ai.enabled", true)) {
            choices.unshift(vscode.l10n.t("Generate with Copilot"));
        }
        const choice = await vscode.window.showQuickPick(choices, { title: vscode.l10n.t("Generate from reviewed telemetry profile") });
        if (!choice) { return; }
        copilot = choice === vscode.l10n.t("Generate with Copilot");
    }
    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Generate Thing Models from profile"), cancellable: true,
    }, async (progress, token) => {
        let lm: LanguageModel | undefined;
        let fallback = false;
        if (copilot) {
            if (!vscode.workspace.isTrusted || !vscode.workspace.getConfiguration(configurationSection, workspace.uri).get<boolean>("ai.enabled", true)) {
                void vscode.window.showInformationMessage(vscode.l10n.t("Copilot generation is disabled or this workspace is untrusted. Generating local baselines."));
                fallback = true;
            } else {
                try {
                    lm = await select(token);
                    if (!lm) {
                        void vscode.window.showInformationMessage(vscode.l10n.t("No Copilot model is available. Generating local baselines."));
                        fallback = true;
                    }
                } catch (error) {
                    checkCancellation(token);
                    if (!(error instanceof vscode.LanguageModelError)) { throw error; }
                    void vscode.window.showWarningMessage(vscode.l10n.t("Copilot is unavailable ({0}). Generating local baselines.", error.code));
                    fallback = true;
                }
            }
        }
        const reports: unknown[] = [];
        let written = 0;
        let issueCount = 0;
        let kept = 0;
        let dropped = 0;
        let needsInput = 0;
        let first: vscode.TextDocument | undefined;
        let complete = false;
        try {
            for (const { stem, conversion } of conversions) {
                if (!conversion) { continue; }
                checkCancellation(token);
                let model = conversion.model;
                let issues: ValidationIssue[] = [];
                let droppedFields = conversion.report.droppedFields;
                if (lm) {
                    try {
                        const result = await enrichModel(conversion, validate, lm, token, (attempt) => progress.report({
                            message: vscode.l10n.t("{0}: generating and validating, attempt {1} of 3", stem, attempt),
                        }));
                        model = result.model;
                        issues = result.issues;
                        droppedFields = [...droppedFields, ...result.droppedFields];
                    } catch (error) {
                        checkCancellation(token);
                        if (!(error instanceof vscode.LanguageModelError)) { throw error; }
                        void vscode.window.showWarningMessage(vscode.l10n.t("Copilot request failed ({0}). Using local baselines for remaining models.", error.code));
                        lm = undefined;
                        fallback = true;
                    }
                }
                checkCancellation(token);
                const document = await writeAndOpenModel(workspace, stem, model, token);
                if (!document) { throw new GenerationCancelled(); }
                first = first || document;
                publishIssues(diagnostics, document, issues);
                reports.push({ file: document.uri.path.split("/").pop(), ...conversion.report, droppedFields, issues });
                written++;
                issueCount += issues.length;
                kept += (isObject(model.properties) ? Object.keys(model.properties).length : 0) +
                    (isObject(model.events) ? Object.keys(model.events).length : 0);
                dropped += droppedFields.length;
                needsInput += conversion.report.needsInput.length;
            }
            complete = true;
        } finally {
            if (first) { await vscode.window.showTextDocument(first); }
            if (written) {
                output.clear();
                output.appendLine(JSON.stringify({ written, complete, kept, dropped, needsInput, skippedEmptyGroups: empty, reports }, null, 2));
                const message = vscode.l10n.t("{0} Thing Models written; {1} fields kept, {2} dropped; {3} items needing input; {4} empty groups skipped; {5} issues remaining.",
                    written, kept, dropped, needsInput, empty, issueCount);
                const notify = issueCount ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
                void notify(complete ? message : vscode.l10n.t("Generation stopped early. {0}", message),
                    vscode.l10n.t("View report")).then((answer) => { if (answer) { output.show(); } });
                void TelemetryClient.sendEvent("wot.generate", {
                    mode: copilot ? fallback ? "fallback" : "copilot" : "deterministic", source: "profile",
                    outcome: !complete ? "stopped" : issueCount ? "needsRepair" : "success", promptVersion: profilePromptVersion,
                }, undefined, { models: written, issues: issueCount });
            }
        }
    });
}

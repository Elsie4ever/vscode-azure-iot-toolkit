// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { createDataSummaryCodec } from "../core/summary/codec";
import { createModelValidator, ModelValidator } from "../core/validate";

type Context = Pick<vscode.ExtensionContext, "extensionUri">;

async function bundledSchema(context: Context, file: string): Promise<unknown> {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "resources", "wot", file));
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
}

/** Checks Thing Models against the bundled W3C TM schema. */
export async function loadValidator(context: Context): Promise<ModelValidator> {
    return createModelValidator(await bundledSchema(context, "tm-json-schema-validation.json"));
}

/** Reads, checks and writes device data summaries with the bundled summary schema. */
export async function dataSummaryCodec(context: Context): Promise<ReturnType<typeof createDataSummaryCodec>> {
    return createDataSummaryCodec(await bundledSchema(context, "data-summary.schema.json") as Parameters<typeof createDataSummaryCodec>[0]);
}

// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import * as vscode from "vscode";
import { ProfileOptions } from "../core/profile/profile";
import { EnvelopeMapping } from "../core/telemetry/normalize";
import { configurationSection } from "./folders";

export function configuredProfileOptions(uri: vscode.Uri): ProfileOptions {
    const config = vscode.workspace.getConfiguration(configurationSection, uri);
    return {
        maxMessages: config.get<number>("maxSampleMessages", 10000),
        groupSimilarityThreshold: config.get<number>("groupSimilarityThreshold", 0.8),
        envelopeMapping: config.get<Partial<EnvelopeMapping>>("envelopeMapping", {}),
    };
}

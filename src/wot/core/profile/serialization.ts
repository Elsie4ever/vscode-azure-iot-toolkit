// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import Ajv, { AnySchema, ValidateFunction } from "ajv";
import { TelemetryProfile } from "./model";

export function createProfileCodec(schema: AnySchema): {
    parse(text: string): TelemetryProfile;
    serialize(profile: TelemetryProfile): string;
} {
    const validate: ValidateFunction<TelemetryProfile> = new Ajv({ allErrors: true, strict: false }).compile<TelemetryProfile>(schema);
    function checked(value: unknown): TelemetryProfile {
        if (!validate(value)) {
            const errors = (validate.errors || []).map((error) => `${error.instancePath || "/"}: ${error.message}`).join("; ");
            throw new Error(`Invalid telemetry profile: ${errors}`);
        }
        return value;
    }
    return {
        parse(text) {
            let value: unknown;
            try {
                value = JSON.parse(text);
            } catch (error) {
                if (!(error instanceof SyntaxError)) {
                    throw error;
                }
                throw new Error("Invalid telemetry profile JSON.");
            }
            return checked(value);
        },
        serialize(profile) {
            return JSON.stringify(checked(profile), null, 2) + "\n";
        },
    };
}

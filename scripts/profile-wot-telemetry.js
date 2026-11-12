// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

const fs = require("fs/promises");
const path = require("path");
const { fileTelemetrySource } = require("../out/src/wot/core/telemetry/source");
const { profileTelemetry } = require("../out/src/wot/core/profile/profile");
const { createProfileCodec } = require("../out/src/wot/core/profile/serialization");
const schema = require("../resources/wot/telemetry-profile.schema.json");

(async () => {
    const [input, output, limit] = process.argv.slice(2);
    if (!input || !output || !output.endsWith(".profile.json")) {
        throw new Error("Usage: node scripts\\profile-wot-telemetry.js <samples.json|jsonl> <output.profile.json> [maxMessages]");
    }
    const profile = await profileTelemetry([fileTelemetrySource(input)],
        limit === undefined ? {} : { maxMessages: Number(limit) });
    await fs.writeFile(output, createProfileCodec(schema).serialize(profile), { flag: "wx" });
    console.log(`Wrote ${path.basename(output)}: ${profile.source.messagesAccepted} accepted messages, ` +
        `${profile.source.deviceCount} devices, ${profile.groups.length} groups, ${profile.warnings.length} warnings. Local profiling only.`);
})().catch((error) => {
    // Do not print parser stacks or source records.
    console.error(error.code ? `Profile I/O failed (${error.code}).` : error.message);
    process.exitCode = 1;
});

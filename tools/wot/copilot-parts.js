// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Prompt experiments with the extension's own code (run `npm run compile` first):
//
//   node tools/wot/copilot-parts.js prompts <summary.json> <output-folder> [--instructions "..."] [--include-device-names]
//       Writes part-1.prompt.md, part-2.prompt.md, ... exactly as Generate Thing Models using Copilot sends them.
//       Paste each into Copilot Chat and save each answer as part-1.answer.json, part-2.answer.json, ... in the same folder.
//
//   node tools/wot/copilot-parts.js check <summary.json> <folder> [--instructions "..."] [--expectations <json>]
//       Checks every answer, builds the models the extension would write, and reports dataset expectations
//       (see bugbash-hub-2.expectations.json). Output never contains answer or summary content, only check names.

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../..");
const core = path.join(root, "out", "src", "wot", "core");
const load = (name) => {
    try { return require(path.join(core, name)); }
    catch { throw new Error("Run npm run compile first: " + name + " is missing."); }
};
const { buildDoPrompt, deviceTypeScopes, draftDoReply } = load("ai/doGeneration");
const { checkEnrichment, emptyEnrichment, fieldKey, mergeEnrichment, promptFields, promptParts } = load("ai/enrichment");
const { createDataSummaryCodec } = load("summary/codec");
const { createModelValidator } = load("validate");

const read = (file) => fs.readFileSync(file, "utf8");
const option = (args, name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };

function setup(args) {
    const codec = createDataSummaryCodec(JSON.parse(read(path.join(root, "resources", "wot", "data-summary.schema.json"))));
    const prompts = path.join(root, "resources", "wot", "prompts");
    const text = read(args[1]);
    let summary;
    try { summary = codec.parse(text); } catch { summary = codec.importTables([{ name: path.basename(args[1]), text }]); }
    const context = { org: "example", confirmedTypes: [], instructions: option(args, "--instructions") || "", includeDeviceNames: args.includes("--include-device-names") };
    const reference = { notes: read(path.join(prompts, "reference", "fabric-example.notes.md")),
        summary: codec.parse(read(path.join(prompts, "reference", "fabric-example.data-summary.json"))) };
    const parts = promptParts(promptFields(summary));
    return { summary, context, template: read(path.join(prompts, "generate.prompt.md")), reference, parts };
}

function prompts(args) {
    const { summary, context, template, reference, parts } = setup(args);
    fs.mkdirSync(args[2], { recursive: true });
    parts.forEach((fields, index) => {
        const text = buildDoPrompt(template, summary, context, reference, { fields, index, count: parts.length });
        fs.writeFileSync(path.join(args[2], `part-${index + 1}.prompt.md`), text);
        console.log(`part-${index + 1}.prompt.md  ${fields.length} fields  ${text.length} characters`);
    });
}

function check(args) {
    const { summary, context, parts } = setup(args);
    const validate = createModelValidator(JSON.parse(read(path.join(root, "resources", "wot", "tm-json-schema-validation.json"))));
    const scope = { deviceTypes: deviceTypeScopes(summary).map((type) => ({ name: type.name, components: type.components })),
        fixedClasses: new Set((summary.decisions?.classifications || []).map((item) => fieldKey(item.source, item.path))),
        instructed: context.instructions.trim().length > 0 };
    const merged = emptyEnrichment();
    let failed = false;
    parts.forEach((fields, index) => {
        const file = path.join(args[2], `part-${index + 1}.answer.json`);
        if (!fs.existsSync(file)) { console.log(`FAIL  part-${index + 1}.answer.missing`); failed = true; return; }
        const checked = checkEnrichment(read(file), { ...scope, fields, first: index === 0 });
        if (!checked.enrichment) { console.log(`FAIL  part-${index + 1}: ${checked.errors.join(", ")}`); failed = true; return; }
        mergeEnrichment(merged, checked.enrichment);
        const described = fields.filter((field) => checked.enrichment.fields.has(fieldKey(field.source, field.path))).length;
        console.log(`${described === fields.length ? "PASS" : "WARN"}  part-${index + 1}: ${described} of ${fields.length} fields described, ${checked.dropped} entries dropped`);
    });
    let reply;
    try { reply = draftDoReply(summary, context, validate, merged); }
    catch { console.log("FAIL  models.invalid"); return 1; }
    console.log(`PASS  models: ${reply.models.length} valid Thing Models for ${reply.deviceTypes.length} device types`);
    const expectations = option(args, "--expectations") ? JSON.parse(read(option(args, "--expectations"))) : [];
    expectations.forEach((expectation, index) => {
        const matches = (choice) => (reply[choice.section] || []).some((item) => {
            const rendered = JSON.stringify(item).toLowerCase();
            return (choice.contains || []).every((part) => rendered.includes(part.toLowerCase())) &&
                Object.entries(choice.match || {}).every(([key, value]) => String(item[key]).toLowerCase() === String(value).toLowerCase());
        });
        const ok = expectation.anyOf.some(matches);
        if (!ok) { failed = true; }
        console.log(`${ok ? "PASS" : "FAIL"}  expectations.${index + 1} ${expectation.label}`);
    });
    return failed ? 1 : 0;
}

try {
    const args = process.argv.slice(2);
    if (args[0] === "prompts" && args.length >= 3) { prompts(args); }
    else if (args[0] === "check" && args.length >= 3) { process.exitCode = check(args); }
    else { console.log("Usage: node tools/wot/copilot-parts.js prompts|check <summary.json> <folder> [--instructions text] [--expectations file]"); process.exitCode = 2; }
} catch (error) {
    console.log("FAIL  " + (error instanceof Error && error.message.startsWith("Run npm") ? error.message : "input.contract.invalid"));
    process.exitCode = 1;
}

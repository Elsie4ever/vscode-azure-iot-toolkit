// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

/** A field row of the prompt's FIELDS table, as a fake Copilot reads it. */
export interface PromptRow { id: string; source: string; path: string; suggestedClass: string; }

export function promptRows(prompt: string): PromptRow[] {
    const evidence = prompt.slice(prompt.indexOf("# DATA SUMMARY"));
    const rows = new Map<string, PromptRow>();
    for (const match of evidence.matchAll(/^\| (F\d+) \| ([^|]+?) \| ([^|]+?) \|.*\| ([a-z-]+) \|$/gm)) {
        if (!rows.has(match[1])) { rows.set(match[1], { id: match[1], source: match[2], path: match[3], suggestedClass: match[4] }); }
    }
    return [...rows.values()];
}

/** A fake Copilot answer for one part: every field described with high confidence, adjusted per field by `tweak`. */
export function fakeAnswer(prompt: string, tweak: (row: PromptRow) => object = () => ({}), extra: object = {}): string {
    return JSON.stringify({
        fields: promptRows(prompt).map((row) => ({ id: row.id, title: "Title " + row.path, description: "Likely " + row.path + ".",
            confidence: "high", evidence: "Name and values.", ...tweak(row) })),
        suggestions: [], deviceTypes: [], components: [], questions: [], additions: [], ...extra,
    });
}

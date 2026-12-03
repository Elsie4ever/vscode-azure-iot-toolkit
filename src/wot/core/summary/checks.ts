// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Coverage checks shown at the top of the Device Data Summary editor: what the sample is missing, why it matters for
// the models, and the fix. Device names appear only in this local editor, never in Copilot prompts.

import { shapeTokens } from "./shape";
import { DataSummary } from "./model";

export type CheckAction =
    | { type: "copyTwinQuery"; label: string; devices: string[] }
    | { type: "exactRanges"; label: string }
    | { type: "addSamples"; label: string };
export interface CoverageCheck { id: string; level: "ok" | "warn" | "info"; title: string; facts: string; detail?: string; action?: CheckAction; }

/** Below this many sampled messages per data kind the sample is called small (guidance: roughly 100 to 1,000). */
export const minimumMessages = 100;
/** Samples spanning fewer days than this get a narrow-range warning. */
export const minimumDays = 3;
/** Devices with fewer sampled messages than this may have incomplete field lists. */
export const minimumDeviceMessages = 5;

const number = (value: number): string => value.toLocaleString("en-US");
const plural = (count: number, word: string): string => `${number(count)} ${word}${count === 1 ? "" : "s"}`;
const names = (ids: string[], limit = 3): string => ids.slice(0, limit).join(", ") + (ids.length > limit ? ` and ${ids.length - limit} more` : "");
const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function fieldKeys(shape: string): Set<string> {
    const keys = new Set<string>();
    for (const token of shapeTokens(shape)) {
        const first = token.indexOf(":"), last = token.lastIndexOf(":");
        if (first > 0 && last > first) { keys.add(JSON.stringify([token.slice(0, first), token.slice(first + 1, last)])); }
    }
    return keys;
}

export function coverageChecks(summary: DataSummary): CoverageCheck[] {
    const checks: CoverageCheck[] = [];
    const local = summary.local;
    const canAdd = local?.origin === "samples" && !!local.sources?.length;
    const addSamples: CheckAction | undefined = canAdd ? { type: "addSamples", label: "Add samples…" } : undefined;
    const entities = local?.origin === "samples" ? local.entities : undefined;
    const sampled = (kind: string): string => {
        const row = summary.overview.find((item) => item.EventKind === kind);
        const total = local?.kindTotals?.[kind];
        const messages = row?.Observations || 0;
        return total !== undefined && total > messages ? `${number(messages)} sampled of ${plural(total, "message")}` : plural(messages, "message");
    };

    const telemetry = summary.overview.find((row) => row.EventKind === "measurement");
    const messageTypes = new Set(summary.messageShapes.filter((row) => row.EventKind !== "lifecycle" && row.MessageType).map((row) => row.MessageType)).size;
    checks.push(!telemetry ?
        { id: "telemetry", level: "warn", title: "Telemetry", facts: "none in this summary", detail: "The models will have no measurements. Add a telemetry export.",
            ...(addSamples ? { action: addSamples } : {}) } :
        { id: "telemetry", level: telemetry.Observations < minimumMessages ? "warn" : "ok", title: "Telemetry",
            facts: [plural(telemetry.Entities, "device"), sampled("measurement"), messageTypes ? plural(messageTypes, "message type") : ""].filter(Boolean).join(" · "),
            ...(telemetry.Observations < minimumMessages ? { detail: "Small sample: aim for 100 to 1,000 messages.", ...(addSamples ? { action: addSamples } : {}) } : {}) });

    const twin = summary.overview.find((row) => row.EventKind === "lifecycle");
    const withoutTwin = entities ? entities.filter((entity) => ![...fieldKeys(entity.shape)].some((key) => /^\["(?:reported|desired)"/.test(key))).map((entity) => entity.id).sort() : [];
    if (!twin) {
        checks.push({ id: "twin", level: "warn", title: "Twin updates", facts: "none in this summary",
            detail: "The models will have no reported or desired properties. Export the device twin table too.",
            action: { type: "copyTwinQuery", label: "Copy twin query", devices: [] } });
    } else if (withoutTwin.length) {
        checks.push({ id: "twin", level: "warn", title: "Twin updates", facts: `${number(entities.length - withoutTwin.length)} of ${plural(entities.length, "device")}`,
            detail: `${plural(withoutTwin.length, "device")} (${names(withoutTwin)}) sent no twin data, so their reported and desired properties are missing from their models.`,
            action: { type: "copyTwinQuery", label: "Copy twin query for these devices", devices: withoutTwin.slice(0, 1000) } });
    } else {
        checks.push({ id: "twin", level: twin.Observations < minimumMessages ? "warn" : "ok", title: "Twin updates",
            facts: `${plural(twin.Entities, "device")} · ${sampled("lifecycle")}`,
            ...(twin.Observations < minimumMessages ? { detail: "Small sample: aim for 100 to 1,000 twin updates.", ...(addSamples ? { action: addSamples } : {}) } : {}) });
    }

    const exact = local?.exactRanges?.length || 0;
    if (exact) {
        checks.push({ id: "ranges", level: "ok", title: "Ranges", facts: `from all data · ${plural(exact, "numeric field")}`,
            detail: "Imported from the statistics query; ranges in this editor cover all data, not just the sample.",
            action: { type: "exactRanges", label: "Update exact ranges…" } });
    } else if (local?.timeRange) {
        const span = Date.parse(local.timeRange.end) - Date.parse(local.timeRange.start);
        const days = Math.max(1, Math.ceil(span / 86400000));
        const length = span < 86400000 ? plural(Math.max(1, Math.round(span / 3600000)), "hour") : plural(days, "day");
        const facts = `${length} (${day(local.timeRange.start)} – ${day(local.timeRange.end)})`;
        checks.push(days < minimumDays ?
            { id: "ranges", level: "warn", title: "Time span", facts,
                detail: "Ranges may be narrow: values that only appear weekly or under heavy load are not in the sample.",
                action: { type: "exactRanges", label: "Get exact ranges…" } } :
            { id: "ranges", level: "ok", title: "Time span", facts, action: { type: "exactRanges", label: "Get exact ranges…" } });
    }

    const cut = (local?.files || []).filter((file) => file.truncated).map((file) => file.name);
    if (cut.length) {
        checks.push({ id: "truncated", level: "warn", title: "Files cut off", facts: names(cut),
            detail: "These files stopped at the per-file limit (maxObservationsPerFile); the summary describes only their first part." });
    }

    const few = entities ? entities.filter((entity) => entity.observations < minimumDeviceMessages).map((entity) => entity.id).sort() : [];
    if (few.length) {
        checks.push({ id: "few", level: "warn", title: "Few messages", facts: plural(few.length, "device"),
            detail: `${names(few)} sent fewer than ${minimumDeviceMessages} messages, so their field lists may be incomplete.`, ...(addSamples ? { action: addSamples } : {}) });
    }

    return checks;
}

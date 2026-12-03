// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Mirror the reference summarizer's Kusto datetime coercion and microsecond normalization.
export function kustoDate(value: unknown): string | undefined {
    if (typeof value !== "string") { return; }
    const match = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(value);
    if (!match) { return; }
    const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!year || month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
        Number(match[4] || 0) > 23 || Number(match[5] || 0) > 59 || Number(match[6] || 0) > 59) { return; }
    const date = `${match[1]}-${match[2]}-${match[3]}T${match[4] || "00"}:${match[5] || "00"}:${match[6] || "00"}${match[8] || "Z"}`;
    const time = Date.parse(date);
    if (!Number.isFinite(time)) { return; }
    return new Date(time).toISOString().slice(0, 19) + "." + (match[7] || "").slice(0, 6).padEnd(6, "0") + "0Z";
}

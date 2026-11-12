// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

/* global acquireVsCodeApi */
(() => {
    const vscode = acquireVsCodeApi();
    const main = document.getElementById("review");
    const actions = document.getElementById("actions");
    const status = document.getElementById("status");
    let profile;
    let aiEnabled = false;
    const disabled = new WeakMap();

    function element(tag, text, parent) {
        const node = document.createElement(tag);
        if (text !== undefined) { node.textContent = text; }
        if (parent) { parent.appendChild(node); }
        return node;
    }
    function send(type, extra = {}) {
        document.querySelectorAll("button, input, select, textarea").forEach((control) => {
            disabled.set(control, control.disabled); control.disabled = true;
        });
        status.textContent = "Working...";
        vscode.postMessage({ type, profile, ...extra });
    }
    function button(parent, text, action) {
        const node = element("button", text, parent);
        node.type = "button";
        node.addEventListener("click", action);
        return node;
    }
    function checkbox(parent, label, checked, update) {
        const wrapper = element("label", undefined, parent);
        const input = element("input", undefined, wrapper);
        input.type = "checkbox"; input.checked = checked;
        input.setAttribute("aria-label", label);
        input.addEventListener("change", () => { update(input.checked); status.textContent = "Unsaved changes"; });
        return input;
    }
    function assignments() {
        return profile.groups.map((group) => ({ name: group.name, members: [
            ...group.deviceIds.map((id) => "device:" + id), ...(group.includesUnidentified ? ["unidentified"] : []),
        ] }));
    }
    function render() {
        actions.replaceChildren();
        button(actions, "Save summary", () => send("save"));
        button(actions, "Generate without Copilot", () => send("generate", { copilot: false }));
        if (aiEnabled) { button(actions, "Generate with Copilot", () => send("generate", { copilot: true })); }
        button(actions, "Re-profile samples (keep decisions)", () => send("reprofile"));
        main.replaceChildren();
        element("h2", "Overview", main);
        const source = profile.source;
        element("p", `${source.messagesRead} records read; ${source.messagesAccepted} accepted; ${source.deviceCount} devices; ` +
            `${source.filteredMessages} filtered; ${source.invalidPayloads} invalid payloads. Truncated: ${source.truncated ? "yes" : "no"}.`, main);
        if (source.timeRange) { element("p", `${source.timeRange.start} - ${source.timeRange.end}`, main); }
        const warnings = element("ul", undefined, main);
        profile.warnings.forEach((warning) => element("li", warning, warnings));
        element("p", "Observed ranges are not schema bounds. No writable settings are inferred. Shared fields are duplicated into self-contained models.", main);
        profile.groups.forEach((group, index) => {
            const section = element("section", undefined, main);
            const heading = element("h2", group.name, section); heading.id = `group-${index}`;
            section.setAttribute("aria-labelledby", heading.id);
            const rename = element("label", "Device type name ", section);
            const name = element("input", undefined, rename);
            name.value = group.name;
            name.addEventListener("change", () => { group.name = name.value; status.textContent = "Unsaved changes"; });
            element("p", `${group.messages} messages, ${group.deviceIds.length} identified devices`, section);
            const membership = element("details", undefined, section);
            element("summary", "Manage devices: merge, split, or move", membership);
            const selected = new Set();
            assignments()[index].members.forEach((member) => {
                const label = element("label", undefined, membership);
                label.className = "device";
                checkbox(label, member, false, (checked) => checked ? selected.add(member) : selected.delete(member));
                element("span", member === "unidentified" ? "Unknown device identity" : member.slice(7), label);
            });
            const targetLabel = element("label", "Destination type ", membership);
            const target = element("select", undefined, targetLabel);
            const fresh = element("option", "New device type", target); fresh.value = "new";
            profile.groups.forEach((candidate, other) => {
                if (other !== index) {
                    const option = element("option", candidate.name, target); option.value = String(other);
                }
            });
            const newLabel = element("label", " New type name ", membership);
            const newName = element("input", undefined, newLabel);
            newName.placeholder = "New device type";
            function move(all) {
                const groups = assignments();
                const moving = all ? groups[index].members.slice() : [...selected];
                if (!moving.length) { status.textContent = "Select at least one device."; return; }
                if (target.value === "new") {
                    if (!newName.value.trim()) { status.textContent = "Enter a new device type name."; newName.focus(); return; }
                    groups.push({ name: newName.value.trim(), members: moving });
                } else { groups[Number(target.value)].members.push(...moving); }
                groups[index].members = groups[index].members.filter((member) => !moving.includes(member));
                send("regroup", { groups: groups.filter((item) => item.members.length) });
            }
            button(membership, "Move / split selected", () => move(false));
            button(membership, "Merge entire group into destination", () => move(true));
            const wrapper = element("div", undefined, section); wrapper.className = "table";
            const table = element("table", undefined, wrapper);
            const columnHeading = element("tr", undefined, element("thead", undefined, table));
            ["Include", "Field / source", "Presence", "Types", "Observed values", "Category", "Confirm enum", "Shared", "Notes"].forEach((text) => {
                const th = element("th", text, columnHeading); th.scope = "col";
            });
            const body = element("tbody", undefined, table);
            group.fields.forEach((field) => {
                const row = element("tr", undefined, body);
                checkbox(element("td", undefined, row), `Include ${field.path}`, field.include, (value) => { field.include = value; });
                element("td", `${field.path}\n${field.source}`, row);
                element("td", `${Math.round(field.messagePresence * 100)}% messages; ${Math.round(field.devicePresence * 100)}% devices`, row);
                element("td", Object.keys(field.types).join(" / ") + (field.mixedTypes ? " (mixed)" : "") + (field.format ? `; ${field.format}` : ""), row);
                element("td", field.numeric ? `${field.numeric.minimum} - ${field.numeric.maximum}` :
                    field.trueRatio !== undefined ? `${Math.round(field.trueRatio * 100)}% true` :
                    field.topValues.map((value) => `${JSON.stringify(value.value)} (${value.count})`).join(", "), row);
                const cell = element("td", undefined, row);
                const category = element("select", undefined, cell); category.setAttribute("aria-label", `Category for ${field.path}`);
                ["measurement", "state", "event", "metadata", "identity"].forEach((value) => {
                    const option = element("option", value, category); option.value = value;
                });
                category.value = field.category;
                category.addEventListener("change", () => { field.category = category.value; status.textContent = "Unsaved changes"; });
                element("small", `Suggested: ${field.suggestedCategory}${field.constant ? "; constant" : ""}`, cell);
                const confirm = checkbox(element("td", undefined, row), `Confirm enum for ${field.path}`, field.enumConfirmed,
                    (value) => { field.enumConfirmed = value; });
                confirm.disabled = !field.enumCandidate && !field.enumConfirmed;
                checkbox(element("td", undefined, row), `Shared field ${field.path}`, field.shared, (value) => { field.shared = value; });
                const notes = element("textarea", undefined, element("td", undefined, row));
                notes.value = field.notes; notes.rows = 2; notes.setAttribute("aria-label", `Notes for ${field.path}`);
                notes.addEventListener("change", () => { field.notes = notes.value; status.textContent = "Unsaved changes"; });
            });
        });
    }
    window.addEventListener("message", ({ data }) => {
        if (data.type === "profile") { profile = data.profile; aiEnabled = data.aiEnabled; render(); }
        if (data.type === "status") { status.textContent = data.message; }
        if (data.type === "idle") {
            document.querySelectorAll("button, input, select, textarea").forEach((node) => {
                node.disabled = disabled.has(node) ? disabled.get(node) : node.disabled;
            });
        }
    });
    vscode.postMessage({ type: "ready" });
})();

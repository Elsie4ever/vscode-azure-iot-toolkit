// Device data summary editor (webview). Renders the view model posted by the extension; never evaluates data as HTML.

const vscode = acquireVsCodeApi();
/** @param {import("../../../src/wot/core/messages/summaryEditor").SummaryEditorRequest} message */
const send = (message) => vscode.postMessage(message);
const app = document.getElementById("app");
let view;
let state = Object.assign({ tab: "deviceTypes", text: "", source: "", component: "", deviceType: "", kind: "", selected: "", dismissed: [] },
    vscode.getState() || {});
// Tabs and filters that no longer exist (the Tags tab, separate twin sources) fall back to their nearest replacement.
if (["board", "diagram", "tags"].includes(state.tab)) { state.tab = "properties"; }
if (state.tab === "messages") { state.tab = "deviceTypes"; }
if (state.source === "reported" || state.source === "desired") { state.source = "twin"; }
if (state.source === "measurement") { state.source = "telemetry"; }

const sourceKinds = { "measurement": "telemetry", "reported": "twin", "desired": "twin" };
const notInModel = "message-metadata";
const commonUnits = ["percent", "degree Celsius", "degree Fahrenheit", "kelvin", "volt", "ampere", "watt", "kilowatt hour", "hertz", "pascal",
    "hectopascal", "bar", "meter", "kilometer", "meter per second", "kilometer per hour", "second", "minute", "hour", "millisecond",
    "decibel", "dBm", "lux", "parts per million", "kilogram", "liter", "liter per minute", "degree", "revolutions per minute"];

function save(patch) {
    state = Object.assign(state, patch);
    vscode.setState(state);
}

function h(tag, attributes, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes || {})) {
        if (value === undefined || value === null || value === false) { continue; }
        if (name.startsWith("on")) { element.addEventListener(name.slice(2), value); }
        else if (name === "className") { element.className = value; }
        else if (name === "value") { element.value = value; }
        else { element.setAttribute(name, value === true ? "" : String(value)); }
    }
    for (const child of children.flat(Infinity)) {
        if (child === undefined || child === null || child === false) { continue; }
        element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
}

const number = (value) => typeof value === "number" ? value.toLocaleString() : "";
const plural = (count, word) => `${number(count)} ${word}${count === 1 ? "" : "s"}`;
const fieldByKey = (key) => view.fields.find((field) => field.key === key);
/** Field keys are JSON [source, path] pairs (built by the extension); the key of a desired field's reported twin. */
const reportedKey = (key) => {
    try {
        const [source, path] = JSON.parse(key);
        return source === "desired" ? JSON.stringify(["reported", path]) : undefined;
    } catch (error) { return undefined; }
};
const hasComponents = () => view.totals.components.length > 0;

function badge(field) {
    return h("span", { className: `badge ${sourceKinds[field.source] || "other"}` }, field.sourceLabel);
}

function select(key) {
    save({ selected: key });
    render();
}

function toast(message) {
    const element = h("div", { className: "toast", role: "status" }, message);
    document.body.append(element);
    setTimeout(() => element.remove(), 3500);
}

// ----- Header -----

function header() {
    const totals = view.totals;
    const stat = (label, value) => h("div", { className: "stat" }, h("div", { className: "stat-value" }, value), h("div", { className: "stat-label" }, label));
    return h("header", {},
        h("div", { className: "title-row" },
            h("h1", {}, "Device data summary"),
            h("div", { className: "actions" },
                h("button", { onclick: () => send({ type: "generate", copilot: true }) }, "Generate with Copilot"),
                h("button", { className: "secondary", onclick: () => send({ type: "generate", copilot: false }) }, "Generate without Copilot"),
                h("button", { className: "secondary", onclick: () => send({ type: "openText" }) }, "Open as Text"))),
        h("div", { className: "stats" },
            stat("devices", number(totals.devices)),
            stat("devices with a model", totals.typed ? `${number(totals.typed)} of ${number(totals.devices)}` : "none yet"),
            stat("device types", number(view.deviceTypes.length)),
            hasComponents() ? stat("components", totals.components.join(", ")) : null),
        coverage(),
        instructionsBox(),
        view.warnings.length ? h("ul", { className: "warnings" }, view.warnings.map((warning) => h("li", {}, warning))) : null);
}

function instructionsBox() {
    let text = view.instructions || "";
    const commit = () => { if (text.trim() !== (view.instructions || "")) { send({ type: "setInstructions", text }); } };
    return h("details", { className: "instructions", open: view.instructions ? true : undefined },
        h("summary", {}, view.instructions ? "Instructions for Copilot (saved)" : "Instructions for Copilot (optional)"),
        h("textarea", { rows: "3", maxlength: String(view.instructionsMaxLength), "aria-label": "Instructions for Copilot",
            placeholder: "e.g. add more properties for battery status; use metric units; the devices are industrial water pumps",
            oninput: (event) => { text = event.target.value; }, onchange: commit }, view.instructions || ""),
        h("div", { className: "hint" }, "Used by Generate with Copilot, together with your device types, units and meanings. " +
            "Saved in this file. Do not include device IDs."));
}

const when = (iso) => iso.slice(0, 16).replace("T", " ");

function coverage() {
    const data = view.coverage;
    const icon = { ok: "✓", warn: "⚠", info: "ℹ" };
    const act = (action) => send(action.type === "copyTwinQuery" ? { type: "copyTwinQuery", devices: action.devices } : { type: action.type });
    const link = (label, type) => h("button", { className: "link", onclick: () => send({ type }) }, label);
    return h("section", { className: "coverage", "aria-label": "Sample coverage" },
        (view.checks || []).map((check) => h("div", { className: `check ${check.level}` },
            h("span", { className: "check-icon", "aria-hidden": "true" }, icon[check.level]),
            h("div", {}, h("strong", {}, check.title), ` · ${check.facts}`, check.detail ? h("div", { className: "hint" }, check.detail) : null),
            check.action ? h("button", { className: check.action.type === "copyTwinQuery" || check.level === "warn" ? "" : "secondary",
                onclick: () => act(check.action) }, check.action.label) : h("span"))),
        data.timeRange ? h("div", { className: "hint" }, `Sampled ${when(data.timeRange.start)} – ${when(data.timeRange.end)} UTC`) : null,
        h("div", { className: "dropbar" }, "Drop more sample files or a statistics result anywhere on this editor (hold Shift when dragging from the Explorer) · ",
            data.canAddSamples ? [link("Add samples…", "addSamples"), " · "] : null, link("Paste rows", "pasteRows"), " · ",
            link("Copy Fabric export query", "copyQuery"), " · ", link("Import exact ranges…", "importStatistics")));
}

/** Files or rows dropped from outside the editor are added to the summary. */
function externalDrop(event) {
    const types = [...event.dataTransfer.types];
    return types.includes("Files") || types.includes("text/uri-list") || types.includes("application/vnd.code.uri-list");
}
document.addEventListener("dragover", (event) => { if (externalDrop(event)) { event.preventDefault(); document.body.classList.add("dropping"); } });
document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) { document.body.classList.remove("dropping"); } });
document.addEventListener("drop", async (event) => {
    if (!externalDrop(event)) { return; }
    event.preventDefault();
    document.body.classList.remove("dropping");
    const list = event.dataTransfer.getData("application/vnd.code.uri-list") || event.dataTransfer.getData("text/uri-list");
    const uris = list.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
    if (uris.length) { send({ type: "dropUris", uris }); return; }
    for (const file of [...event.dataTransfer.files]) {
        if (file.size <= 50 * 1024 * 1024) { send({ type: "dropText", name: file.name, text: await file.text() }); }
        else { toast(`${file.name} is larger than 50 MB; drop it from the Explorer (hold Shift) instead.`); }
    }
});

function tabs() {
    const tab = (id, label) => h("button", { role: "tab", className: state.tab === id ? "tab active" : "tab", "aria-selected": state.tab === id ? "true" : "false",
        onclick: () => { save({ tab: id }); render(); } }, label);
    return h("nav", { role: "tablist" }, tab("deviceTypes", `Device types (${view.deviceTypes.length})`), tab("properties", `Affordances (${view.fields.length})`));
}

// ----- Device types -----

function groups() {
    return view.deviceTypes.map((type) => ({ name: type.name, decided: type.decided, shapes: type.shapes.map((shape) => shape.signature),
        title: type.title || "", description: type.description || "", id: type.id || "" }));
}
function shapeOf(signature) {
    for (const type of view.deviceTypes) {
        const shape = type.shapes.find((item) => item.signature === signature);
        if (shape) { return shape; }
    }
    return undefined;
}
function sendGroups(next) {
    send({ type: "setDeviceTypes", groups: next.filter((group) => group.shapes.length).map(({ name, shapes, title, description, id }) => ({ name, shapes,
        ...(title ? { title } : {}), ...(description ? { description } : {}), ...(id ? { id } : {}) })) });
}
/** Name for a group the developer has not named: the suggested names of its devices, joined. */
function derivedName(shapes) {
    return [...new Set(shapes.map((signature) => shapeOf(signature)?.defaultName || "Device"))].join(" + ");
}
/** Moves all devices of one device type into another, keeping the target's name. */
function mergeTypes(from, into) {
    const next = groups();
    next[into].shapes.push(...next[from].shapes);
    next[from].shapes = [];
    sendGroups(next);
}
/** Turns one group of devices (one field layout) into its own device type. */
function splitOff(signature) {
    const next = groups();
    for (const group of next) { group.shapes = group.shapes.filter((shape) => shape !== signature); }
    next.push({ name: "", decided: false, shapes: [signature], title: "", description: "", id: "" });
    for (const group of next) {
        if (!group.decided && group.shapes.length) { group.name = derivedName(group.shapes); }
    }
    sendGroups(next);
}
function renameGroup(index, name) {
    const next = groups();
    if (!name.trim() || next[index].name === name.trim()) { return; }
    next[index].name = name.trim();
    sendGroups(next);
}
const absoluteUri = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s{}]+$/;
/** Why a model ID cannot be used, or "" when it can (empty means the default ID). */
function idProblem(index, id) {
    if (!id) { return ""; }
    if (!absoluteUri.test(id)) { return "Use an absolute URI without spaces, for example urn:contoso:models:pump:1."; }
    const other = view.deviceTypes.find((type, position) => position !== index && (type.id || type.defaultId).toLowerCase() === id.toLowerCase());
    return other ? `Already used by ${other.name}. Each device type needs its own ID.` : "";
}
function setDetails(index, patch) {
    const next = groups();
    Object.assign(next[index], patch);
    sendGroups(next);
}
/** The device type's model title, description and ID: empty boxes show the defaults generation uses. */
function modelDetails(type, position) {
    const draft = { title: type.title || "", description: type.description || "", id: type.id || "" };
    const set = ["title", "description", "id"].filter((key) => draft[key]).length;
    const error = h("div", { className: "md-error", role: "alert" });
    const commit = () => {
        const next = { title: draft.title.trim(), description: draft.description.trim(), id: draft.id.trim() };
        const problem = idProblem(position, next.id);
        error.textContent = problem;
        idBox.classList.toggle("invalid", !!problem);
        if (problem || next.title === (type.title || "") && next.description === (type.description || "") && next.id === (type.id || "")) { return; }
        setDetails(position, next);
    };
    const row = (label, control, note) => h("div", { className: "md-row" }, h("label", { className: "md-label" }, label), control, note);
    const idBox = h("input", { className: "md-id", value: draft.id, placeholder: type.defaultId, maxlength: "300", spellcheck: "false",
        "aria-label": `Model ID of ${type.name}`, oninput: (event) => { draft.id = event.target.value; }, onchange: commit });
    const open = (state.openDetails || []).includes(type.name);
    const details = h("details", { className: "model-details", open: open || undefined },
        h("summary", {}, "Model title, description and ID", h("span", { className: "md-state" }, set ? `${set} set by you` : "defaults")),
        row("Title", h("input", { value: draft.title, placeholder: `${type.name}   (default: the name, or Copilot's title)`, maxlength: "200",
            "aria-label": `Model title of ${type.name}`, oninput: (event) => { draft.title = event.target.value; }, onchange: commit })),
        row("Description", h("textarea", { rows: "3", maxlength: "2000", placeholder: "Default: written by Copilot, or a standard sentence without Copilot",
            "aria-label": `Model description of ${type.name}`, oninput: (event) => { draft.description = event.target.value; }, onchange: commit }, draft.description),
        draft.description ? h("div", { className: "hint" }, "Used as given. Copilot won't change it.") : null),
        row("Model ID", idBox, h("div", {}, error, draft.id ? h("div", { className: "hint" }, "Component models get IDs derived from this one.") : null)),
        h("div", { className: "hint md-file" }, "The file name comes from the name above. Saved in this summary and used every time you generate."));
    details.addEventListener("toggle", () => {
        const names = new Set(state.openDetails || []);
        if (details.open) { names.add(type.name); } else { names.delete(type.name); }
        save({ openDetails: [...names] });
    });
    return details;
}
const fieldList = (paths) => paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");

function deviceTypesTab() {
    const index = (name) => view.deviceTypes.findIndex((type) => type.name === name);
    const banners = view.similar.filter((pair) => !state.dismissed.includes(`${pair.left}|${pair.right}`)).map((pair) => h("div", { className: "merge-banner" },
        pair.differentBy ? [h("strong", {}, `Same fields, different ${pair.differentBy}: `),
            `${pair.left} and ${pair.right} send the same fields but report different ${pair.differentBy} values, so they are separate device types. Merge them if they are the same kind of device.`] :
            [h("strong", {}, "Possibly the same device: "), `${pair.left} and ${pair.right} share ${pair.overlapPct}% of their fields.`],
        h("button", { onclick: () => mergeTypes(index(pair.right), index(pair.left)) }, "Merge them"),
        h("button", { className: "secondary", onclick: () => { save({ dismissed: [...state.dismissed, `${pair.left}|${pair.right}`] }); render(); } }, "Keep separate")));
    const cards = view.deviceTypes.map((type, position) => {
        const groupsOfType = type.shapes.length > 1 ? h("div", { className: "groups" }, type.shapes.map((shape) => h("div", { className: "group" },
            h("div", {}, h("strong", {}, plural(shape.devices, "device")), ` sending the same ${plural(shape.fieldCount, "field")}`,
                shape.split ? ` · ${shape.split.path} = ${shape.split.value}` : ""),
            shape.extra.length ? h("div", { className: "group-diff" }, `+${plural(shape.extra.length, "field")} the others don't send: ${fieldList(shape.extra)}`) : null,
            shape.missing.length ? h("div", { className: "group-diff" }, `−${plural(shape.missing.length, "field")} the others send: ${fieldList(shape.missing)}`) : null,
            h("button", { className: "link", onclick: () => splitOff(shape.signature) }, "Split into its own device type")))) : null;
        const carried = [...new Set(type.shapes.reduce((all, shape) => all.concat(shape.existingTypes), []))];
        const split = type.shapes.length === 1 && type.shapes[0].split;
        return h("article", { className: "device-type" },
            h("div", { className: "device-type-head" },
                h("input", { className: "device-name", value: type.name, "aria-label": "Device type name", maxlength: "100",
                    onchange: (event) => renameGroup(position, event.target.value) }),
                type.decided ? h("span", { className: "tag" }, "set by you") : null),
            h("div", { className: "hint" }, `${plural(type.devices, "device")} · `,
                h("button", { className: "link", title: `Show the affordances of ${type.name}`,
                    onclick: () => { save({ tab: "properties", deviceType: type.name, text: "", source: "", component: "", tag: "", kind: "" }); render(); } },
                plural(type.fields, "field")),
                type.components.length ? ` · components: ${type.components.join(", ")}` : ""),
            split ? h("div", { className: "hint" }, `Devices that report ${split.path} = ${split.value}. Others send the same fields with a different ${split.path}.`) : null,
            carried.length ? h("div", { className: "hint" }, `Devices already assigned: ${carried.join(", ")}`) : null,
            modelDetails(type, position),
            groupsOfType,
            view.deviceTypes.length > 1 ? h("label", { className: "merge" }, "Merge with ",
                h("select", { "aria-label": `Merge ${type.name} with another device type`,
                    onchange: (event) => { if (event.target.value !== "") { mergeTypes(position, Number(event.target.value)); } } },
                    h("option", { value: "" }, "another device type…"),
                    view.deviceTypes.map((other, target) => target === position ? null : h("option", { value: String(target) }, other.name)))) : null);
    });
    return h("section", { className: "device-types-tab" },
        h("p", { className: "hint" }, view.deviceTypes.length > 1 ?
            "Each card becomes one Thing Model. Devices are grouped by the fields they send, and by a type field such as assetType when the fields are the same; " +
            "merge cards that are really the same kind of device. Select a card's field count to see its affordances. " +
            "Names, groups, titles, descriptions and model IDs are saved in this file and used by both generation commands." :
            "All devices sent the same fields, so there is one device type. Rename it to describe the device, and set its model title, description and ID if you know them; " +
            "they are used by both generation commands."),
        banners, h("div", { className: "device-types" }, cards));
}

// ----- Details panel -----

function previewBlock(preview) {
    if (preview.excluded) { return h("div", { className: "preview" }, h("div", {}, h("strong", {}, preview.deviceType), " · not in model"), h("div", { className: "hint" }, preview.excluded)); }
    return h("div", { className: "preview" },
        h("div", {}, h("strong", {}, preview.deviceType), ` · ${preview.file}`),
        h("div", { className: "hint" }, preview.pointer),
        h("pre", {}, JSON.stringify(preview.property, null, 2)));
}

function details(field) {
    const panel = h("aside", { className: "details" });
    if (!field) {
        panel.append(h("p", { className: "hint" }, "Select a field to see its details, choose whether it is in the model and whether it is a property or an event, " +
            "add the unit and meaning you know, and preview what it becomes in the Thing Model."));
        return panel;
    }
    const line = (label, value) => h("div", { className: "detail" }, h("span", { className: "detail-label" }, label), h("span", {}, value));
    let unit = field.unit || "", description = field.description || "";
    const commit = () => {
        if (unit.trim() !== (field.unit || "") || description.trim() !== (field.description || "")) {
            send({ type: "setContext", source: field.source, path: field.path, unit, description });
        }
    };
    const nulls = field.nulls;
    const percent = nulls && nulls.observed && field.observations ? Math.max(1, Math.round(100 * nulls.observed / field.observations)) : 0;
    const kindChoice = h("span", { className: "choice", role: "radiogroup", "aria-label": `Model ${field.path} as` },
        ["property", "event"].map((kind) => h("label", { title: kind === "event" && !field.canBeEvent ? "Only telemetry fields can be events" : "" },
            h("input", { type: "radio", name: "affordance", value: kind, checked: field.kind === kind, disabled: kind === "event" && !field.canBeEvent,
                onchange: () => send({ type: "setAffordance", source: field.source, path: field.path, kind }) }),
            kind === "property" ? " Property" : " Event")));
    panel.append(...[h("h2", { title: field.path }, field.name), badge(field),
        line("Path", field.path), hasComponents() ? line("Component", field.component || "(main)") : null, line("Type", field.type),
        line("In model", h("span", {}, h("label", { className: "inline-check" }, h("input", { type: "checkbox", checked: field.included,
            onchange: (event) => send({ type: "setIncluded", source: field.source, path: field.path, included: event.target.checked }) }),
            "Include in the Thing Model"),
            field.included ? null : h("div", { className: "hint" }, field.decidedClass === notInModel ? "Left out by you." :
                "Left out: it describes the message (for example its timestamp or type), not the device."))),
        field.source !== "measurement" ? line("Twin", field.writable ?
            "Writable: the cloud also sets it in desired properties." : "Read-only: only the device reports it.") : null,
        line("Model as", h("span", {}, kindChoice, h("div", { className: "hint" }, field.canBeEvent ?
            "Event: reported when something happens (an alarm, a door opening). Property: a value the device keeps reporting." :
            "Twin values are properties."))),
        nulls ? line("Null values", h("span", {},
            nulls.observed ? `Sent null in ${percent}% of messages.` : "Never sent null.",
            h("label", { className: "inline-check" }, h("input", { type: "checkbox", checked: nulls.allowed,
                onchange: (event) => send({ type: "setNullable", source: field.source, path: field.path, allowed: event.target.checked }) }), "Can be null"),
            nulls.decided ? h("span", { className: "tag known" }, "set by you") : null)) : null,
        field.removals ? line("Removed", `${plural(field.removals, "time")}: in a twin update, null removes the property. It is not a value, so the type has no null.`) : null,
        field.exact ? line("Range, all data", `${number(field.exact.min)} – ${number(field.exact.max)} (${plural(field.exact.count, "value")}, not a limit)`) : null,
        field.min !== null && field.max !== null ? line(field.exact ? "In the sample" : field.byType ? "Range, all types" : "Range",
            `${number(field.min)} – ${number(field.max)}` + (field.exact ? "" : " (observed, not a limit)")) : null,
        line("Distinct values", number(field.distinct)),
        field.samples.length ? line(field.byType ? "Samples, all types" : "Samples", h("span", {},
            h("span", { className: "samples" }, field.samples.map((value) => h("code", { title: value }, value))),
            field.samplesShared ? null : h("div", { className: "hint" }, "Not sent to Copilot: Identity and Metadata fields are described from their names only."))) : null,
        field.byType ? line("By device type", h("div", { className: "by-type" }, field.byType.map((item) => h("div", {},
            h("strong", {}, item.deviceType),
            item.exactMin !== undefined ? ` ${number(item.exactMin)} – ${number(item.exactMax)} ` : item.min !== null && item.max !== null ? ` ${number(item.min)} – ${number(item.max)} ` : " ",
            h("span", { className: "samples" }, item.samples.slice(0, 3).map((value) => h("code", { title: value }, value))))))) : null,
        field.behavior.length ? line("Behavior", field.behavior.join(", ")) : null,
        h("h3", {}, "What you know"),
        h("div", { className: "hint" }, "Facts you enter are used as given by both generation commands, instead of guesses."),
        line("Unit", h("input", { list: "wot-units", value: unit, maxlength: "100", placeholder: "e.g. percent", "aria-label": `Unit of ${field.path}`,
            oninput: (event) => { unit = event.target.value; }, onchange: commit })),
        line("Meaning", h("textarea", { rows: "3", maxlength: "1000", placeholder: "e.g. Remaining battery charge", "aria-label": `Meaning of ${field.path}`,
            oninput: (event) => { description = event.target.value; }, onchange: commit }, description)),
        h("datalist", { id: "wot-units" }, commonUnits.map((name) => h("option", { value: name }))),
        h("h3", {}, "Preview"),
        field.previews.length ? field.previews.map(previewBlock) : h("div", { className: "hint" }, "Preview unavailable.")]
        .flat().filter((child) => child !== null && child !== undefined && child !== false));
    return panel;
}

function withDetails(content) {
    return h("div", { className: "with-details" }, content, details(fieldByKey(state.selected)));
}

// ----- Properties -----

/** The Kind column and filter: property, event, or not in the model. */
const kindOf = (field) => !field.included ? "excluded" : field.kind;

function filtered() {
    const text = state.text.toLowerCase();
    return view.fields.filter((field) => (!text || field.path.toLowerCase().includes(text)) && (!state.source || sourceKinds[field.source] === state.source) &&
        (!state.component || field.component === (state.component === "(main)" ? "" : state.component)) &&
        (!state.deviceType || field.deviceTypes.includes(state.deviceType)) && (!state.kind || kindOf(field) === state.kind));
}

/** "All 10" when every device type sends the field, otherwise the names. */
function typesText(field) {
    return view.deviceTypes.length > 1 && field.deviceTypes.length === view.deviceTypes.length ? `All ${view.deviceTypes.length}` : field.deviceTypes.join(", ");
}

function propertiesTab() {
    const body = h("tbody");
    const components = hasComponents();
    const several = view.deviceTypes.length > 1;
    const count = h("span", { className: "hint" });
    const fill = () => {
        const rows = filtered();
        count.textContent = rows.length === view.fields.length ? "" : `${number(rows.length)} of ${number(view.fields.length)}`;
        body.replaceChildren(...rows.map((field) => h("tr", { className: field.key === state.selected ? "selected" : "", tabindex: "0",
            onclick: (event) => { if (!event.target.closest("select, button")) { select(field.key); } },
            onkeydown: (event) => { if (event.key === "Enter") { select(field.key); } } },
            components ? h("td", {}, field.component || "(main)") : null,
            h("td", { className: "name", title: field.path }, field.name),
            h("td", {}, badge(field)),
            h("td", { className: field.included ? "" : "not-in-model" }, !field.included ? "Not in model" :
                field.kind === "event" ? h("span", { className: "badge event" }, "Event") : field.writable ? "Property · writable" : "Property"),
            h("td", {}, field.type + (field.nulls && field.nulls.allowed ? " or null" : "")),
            several ? h("td", { className: "types-line", title: field.deviceTypes.join("\n") }, typesText(field)) : null,
            h("td", { className: "numeric", title: field.exact ? "Range over all data (statistics query)" : "Range in the sample" },
                field.exact ? `${number(field.exact.min)} – ${number(field.exact.max)}` : field.min !== null && field.max !== null ? `${number(field.min)} – ${number(field.max)}` : ""),
            h("td", { className: "samples-line", title: field.samples.join("\n") }, field.samples.map((value) => h("code", {}, value))),
            h("td", {}, field.unit ? h("span", { className: "tag known", title: field.description || "" }, field.unit) :
                field.description ? h("span", { className: "tag known", title: field.description }, "meaning") : ""))));
    };
    const filter = (key, label, options) => h("label", {}, label, h("select", { onchange: (event) => { save({ [key]: event.target.value }); fill(); } },
        options.map(([value, text]) => h("option", { value, selected: state[key] === value }, text))));
    const names = [...new Set(view.fields.map((field) => field.component || "(main)"))];
    fill();
    return withDetails(h("section", { className: "properties" },
        h("div", { className: "filters" },
            h("input", { type: "search", placeholder: "Search fields", value: state.text, "aria-label": "Search fields",
                oninput: (event) => { save({ text: event.target.value }); fill(); } }),
            several ? filter("deviceType", "Device type", [["", "All"], ...view.deviceTypes.map((type) => [type.name, type.name])]) : null,
            filter("source", "Source", [["", "All"], ["telemetry", "Telemetry"], ["twin", "Twin"]]),
            filter("kind", "Kind", [["", "All"], ["property", "Property"], ["event", "Event"], ["excluded", "Not in model"]]),
            components ? filter("component", "Component", [["", "All"], ...names.map((name) => [name, name])]) : null, count),
        h("p", { className: "hint" }, "Each field becomes an affordance of its device type's Thing Model: a property, or an event for telemetry you choose. " +
            "A twin field the cloud can also set is one writable property. Select a row to choose whether it is in the model and whether it is a property or an event, " +
            "add its unit and meaning, and preview it. Your changes are saved in this file and used by both generation commands."),
        h("div", { className: "table-wrap" }, h("table", {},
            h("thead", {}, h("tr", {}, [...(components ? ["Component"] : []), "Field", "Source", "Kind", "Type", ...(several ? ["Device types"] : []),
                "Range", "Samples", "Known"].map((name) => h("th", {}, name)))),
            body))));
}

function render() {
    if (!view) { return; }
    const scroll = window.scrollY;
    const content = state.tab === "properties" ? propertiesTab() : deviceTypesTab();
    app.replaceChildren(header(), tabs(), content);
    window.scrollTo(0, scroll);
}

window.addEventListener("message", (event) => {
    const message = event.data;
    if (message && message.type === "view") {
        view = message.view;
        if (state.selected && !fieldByKey(state.selected)) { save({ selected: "" }); }
        if (state.deviceType && !view.deviceTypes.some((type) => type.name === state.deviceType)) { save({ deviceType: "" }); }
        render();
    }
    if (message && message.type === "show" && view) {
        const patch = {};
        if (["deviceTypes", "properties"].includes(message.tab)) { patch.tab = message.tab; }
        if (typeof message.text === "string") { patch.text = message.text; }
        // A desired field the device also reports is shown as its reported (twin) field.
        const twin = typeof message.selected === "string" ? reportedKey(message.selected) : undefined;
        const field = typeof message.selected === "string" ? fieldByKey(message.selected) || (twin && fieldByKey(twin)) : undefined;
        if (field) { patch.selected = field.key; }
        save(patch);
        render();
    }
    if (message && message.type === "error") {
        app.replaceChildren(h("div", { className: "error" }, h("h1", {}, "This data summary cannot be displayed"), h("p", {}, message.message),
            h("button", { onclick: () => send({ type: "openText" }) }, "Open as Text")));
    }
});
send({ type: "ready" });

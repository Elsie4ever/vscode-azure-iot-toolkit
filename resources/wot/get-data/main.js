// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

// Get device data page. Every action goes to the extension, which validates it; this script only renders state.
(function () {
    const vscode = acquireVsCodeApi();
    const app = document.getElementById("app");
    const tableName = /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
    let state = { options: { telemetry: "", twin: "", days: 7, devices: 200 }, sources: [], busy: "" };

    function h(tag, attributes, ...children) {
        const element = document.createElement(tag);
        for (const [name, value] of Object.entries(attributes || {})) {
            if (value === undefined || value === null || value === false) { continue; }
            if (name.startsWith("on")) { element.addEventListener(name.slice(2), value); }
            else if (name === "className") { element.className = value; }
            else { element.setAttribute(name, value === true ? "" : String(value)); }
        }
        for (const child of children.flat(Infinity)) {
            if (child === undefined || child === null || child === false || child === "") { continue; }
            element.append(child instanceof Node ? child : document.createTextNode(String(child)));
        }
        return element;
    }

    function setOption(key, value) {
        const options = Object.assign({}, state.options, { [key]: value });
        state.options = options;
        if ((key === "telemetry" || key === "twin") && value && !tableName.test(value)) { render(); return; }
        vscode.postMessage({ type: "setOptions", options });
    }

    /** Files dropped from the Explorer arrive as URIs; files dropped from the operating system are read here. */
    async function dropped(event) {
        event.preventDefault();
        document.body.classList.remove("dragging");
        const transfer = event.dataTransfer;
        const list = transfer.getData("application/vnd.code.uri-list") || transfer.getData("text/uri-list");
        const uris = list.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
        if (uris.length) { vscode.postMessage({ type: "dropUris", uris }); return; }
        for (const file of [...transfer.files]) {
            if (file.size > 50 * 1024 * 1024) { continue; }
            vscode.postMessage({ type: "dropText", name: file.name, text: await file.text() });
        }
    }

    function field(label, input, note) {
        return h("label", { className: "field" }, h("span", { className: "field-label" }, label, note ? h("span", { className: "hint" }, ` ${note}`) : null), input);
    }

    function tableInput(key, placeholder) {
        const value = state.options[key];
        return h("div", {},
            h("input", { value, placeholder, maxlength: "256", "aria-label": key === "twin" ? "Device twin table" : "Telemetry table",
                onchange: (event) => setOption(key, event.target.value.trim()) }),
            value && !tableName.test(value) ? h("div", { className: "error" }, "Start with a letter or _ and use letters, digits, _, . or -.") : null);
    }

    function select(key, values, label) {
        return h("select", { "aria-label": label, onchange: (event) => setOption(key, Number(event.target.value)) },
            values.map(([value, text]) => h("option", { value: String(value), selected: state.options[key] === value }, text)));
    }

    function render() {
        const busy = !!state.busy;
        const telemetry = state.sources.some((source) => /telemetry/.test(source.detail));
        const twin = state.sources.some((source) => /twin/.test(source.detail));
        app.replaceChildren(
            h("h1", {}, "Get device data"),
            h("p", { className: "lead" }, "A Thing Model is built from a sample of what your devices already send. Export a sample from Fabric, " +
                "bring it here, and the Device Data Summary opens. VS Code does not connect to your devices or to Fabric."),
            h("details", { className: "before", open: true },
                h("summary", {}, h("b", {}, "Before you start")),
                h("ul", {},
                    h("li", {}, "Your IoT Hub data needs to reach a Fabric Eventhouse through the ",
                        h("button", { className: "link", onclick: () => vscode.postMessage({ type: "openAccelerator" }) }, "Azure IoT accelerator workload for Fabric Real-Time Intelligence"),
                        ". It stores one DO Observation per row in a ", h("code", {}, "data"), " column, with ", h("code", {}, "headers"), " and ",
                        h("code", {}, "user_headers"), ". The export query reads these columns."),
                    h("li", {}, "If you route IoT Hub to an Eventstream yourself, the rows are raw IoT Hub messages without these columns, and the query can't read them yet."),
                    h("li", {}, "If your hub isn't linked to Azure Device Registry, ", h("code", {}, "entity_id"),
                        " is empty. That's fine: the query uses the IoT Hub device ID from the headers instead."))),
            h("div", { className: "steps" },
                h("section", { className: "step" },
                    h("h2", {}, h("span", { className: "num" }, "1"), "Copy the export query"),
                    h("p", { className: "hint" }, "Enter your Eventhouse tables once. One query reads both and is copied ready to run."),
                    field("Telemetry table", tableInput("telemetry", "e.g. TelemetryRaw")),
                    field("Device twin table", tableInput("twin", "e.g. PropertiesRaw"), "(optional, recommended)"),
                    h("div", { className: "row" },
                        field("Look back", select("days", [[1, "1 day"], [3, "3 days"], [7, "7 days"], [14, "14 days"], [30, "30 days"]], "Look back")),
                        field("Devices, at most", select("devices", [[50, "50"], [200, "200"], [1000, "1,000"], [5000, "5,000"]], "Devices, at most"))),
                    h("button", { onclick: () => vscode.postMessage({ type: "copyQuery" }) }, "Copy export query"),
                    h("details", {}, h("summary", {}, "What the query keeps"),
                        h("p", { className: "hint" }, "Up to 20 messages for each device and each kind of message (for example motor, hydraulics), " +
                            "spread over the days you chose, so rare messages are not lost. At most 100 per device and data kind, but every kind of message keeps at least one. " +
                            "Devices without an entity ID use their IoT Hub device ID."))),
                h("section", { className: "step" },
                    h("h2", {}, h("span", { className: "num" }, "2"), "Run it in Fabric"),
                    h("ol", {},
                        h("li", {}, "Open your Eventhouse KQL queryset."),
                        h("li", {}, "Paste the query and select ", h("b", {}, "Run"), "."),
                        h("li", {}, "Either ", h("b", {}, "Export → CSV"), ", or click in the result grid, press ", h("code", {}, "Ctrl+A"), " then ", h("code", {}, "Ctrl+C"), ".")),
                    h("p", { className: "hint" }, "Usually 500 to 5,000 rows. Larger results are fine: VS Code keeps a balanced sample.")),
                h("section", { className: "step" },
                    h("h2", {}, h("span", { className: "num" }, "3"), "Bring the result here"),
                    h("div", { className: "drop", tabindex: "0", role: "button", "aria-label": "Add files",
                        onclick: () => vscode.postMessage({ type: "browse" }), onkeydown: (event) => { if (event.key === "Enter" || event.key === " ") { vscode.postMessage({ type: "browse" }); } } },
                        h("strong", {}, "Drop CSV or JSON files here"), h("span", {}, "or click to browse…"),
                        h("span", { className: "hint" }, "Hold Shift while dropping from the Explorer.")),
                    h("div", { className: "or" }, "or"),
                    h("div", { className: "center" }, h("button", { className: "secondary", disabled: busy, onclick: () => vscode.postMessage({ type: "paste" }) }, "Paste copied rows")),
                    state.sources.length ? h("ul", { className: "sources" }, state.sources.map((source, index) => h("li", {},
                        h("span", { className: "source-name", title: source.label }, source.label),
                        h("span", { className: "hint" }, source.detail),
                        h("button", { className: "link", title: `Remove ${source.label}`, "aria-label": `Remove ${source.label}`,
                            onclick: () => vscode.postMessage({ type: "remove", index }) }, "×")))) : null)),
            h("section", { className: "optional" },
                h("b", {}, "Exact ranges from all data (optional). "),
                h("span", { className: "hint" }, "A sample only shows the values it happened to catch. After the summary opens, use Get exact ranges… " +
                    "in its coverage checks: it copies a statistics query for the summary's numeric fields, and ranges are then marked \"all data\".")),
            h("div", { className: "footer" },
                h("span", { className: "hint", role: "status" }, state.busy || (state.sources.length ?
                    `${state.sources.length} source${state.sources.length === 1 ? "" : "s"} ready` + (telemetry || twin ? ` · ${[telemetry ? "telemetry" : "", twin ? "twin updates" : ""].filter(Boolean).join(" and ")}` : "") +
                    (telemetry && !twin ? " · add the twin export too for reported and desired properties" : "") : "Add at least one file or paste rows.")),
                h("button", { disabled: busy || !state.sources.length, onclick: () => vscode.postMessage({ type: "create" }) }, "Create Device Data Summary")));
    }

    document.addEventListener("dragover", (event) => { event.preventDefault(); document.body.classList.add("dragging"); });
    document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) { document.body.classList.remove("dragging"); } });
    document.addEventListener("drop", (event) => { void dropped(event); });
    window.addEventListener("message", (event) => {
        if (event.data && event.data.type === "state") { state = event.data; render(); }
    });
    render();
    vscode.postMessage({ type: "ready" });
})();

// Thing Model preview (webview). Renders the view model posted by the extension; never evaluates model content as HTML.
(function () {
    const vscode = acquireVsCodeApi();
    /** @param {import("../../../src/wot/core/messages/modelPreview").ModelPreviewRequest} message */
    const send = (message) => vscode.postMessage(message);
    const app = document.getElementById("app");
    let preview;
    let state = Object.assign({ model: "", filter: "all" }, vscode.getState() || {});

    const groups = [
        ["measurement", "Telemetry", "Sent by the device; read-only."],
        ["twin", "Twin", "In the device twin; writable when the cloud can set it."],
        ["added", "Added for your instructions", "Not in the data: added because your instructions for Copilot asked for it."],
        ["unknown", "Other", "Source not recorded (for example added or edited by hand)."],
    ];
    const groupOf = (source) => source === "reported" || source === "desired" ? "twin" : source;
    const filters = [
        ["all", "All", () => true],
        ["low", "Low", (card) => card.confidence === "low"],
        ["medium", "Medium", (card) => card.confidence === "medium"],
        ["high", "High", (card) => card.confidence === "high"],
        ["developer", "Your input", (card) => card.origin === "developer" || card.developer],
        ["rules", "Not described by Copilot", (card) => card.origin === "rules"],
    ];

    function save(patch) {
        state = Object.assign(state, patch);
        vscode.setState(state);
        render();
    }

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
    const plural = (count, word, many) => `${count} ${count === 1 ? word : many || word + "s"}`;

    function confidenceBadges(card) {
        const badges = [];
        if (card.origin === "copilot") {
            badges.push(h("span", { className: `confidence ${card.confidence}`, title: "How sure Copilot was about this property's title, description and unit. Check low ones first." },
                `Copilot confidence: ${card.confidence}`));
        }
        if (card.origin === "developer" || card.developer) {
            badges.push(h("span", { className: "confidence developer", title: "A unit or meaning you entered in the Device Data Summary" }, "Your input"));
        }
        if (card.origin === "rules") {
            badges.push(h("span", { className: "confidence rules", title: "Copilot did not describe this property; its title comes from the field name" }, "Not described by Copilot"));
        }
        return badges;
    }

    function card(model, item) {
        const reveal = () => send({ type: "reveal", file: model.file, pointer: item.pointer });
        const facts = [h("span", { className: "badge" }, item.type + (item.format ? ` · ${item.format}` : ""))];
        if (item.unit) { facts.push(h("span", { className: "badge unit" }, item.unit)); }
        if (item.range) { facts.push(h("span", { className: "badge range" }, `range ${item.range[0]} to ${item.range[1]}`)); }
        if (item.values) { facts.push(h("span", { className: "badge", title: item.values.join(", ") }, plural(item.values.length, "allowed value"))); }
        facts.push(item.event ? h("span", { className: "badge event", title: "Modeled as an event: the device reports it when it happens" }, "event") :
            h("span", { className: item.writable ? "badge writable" : "badge" }, item.writable ? "writable" : "read-only"));
        const badges = confidenceBadges(item);
        return h("div", { className: `card ${groupOf(item.source)}${item.hints.length ? " hinted" : ""}`, role: "button", tabindex: "0",
            title: "Show this property in the JSON", onclick: reveal, onkeydown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); reveal(); } } },
            item.parents.length ? h("div", { className: "parents" }, item.parents.join(" › ") + " ›") : null,
            h("div", { className: "card-title" }, h("span", {}, item.title), item.hints.length ? h("span", { className: "hint-count", title: "Open hints" }, `● ${item.hints.length}`) : null),
            h("div", { className: "key" }, item.key),
            badges.length ? h("div", { className: "badges" }, badges) : null,
            h("div", { className: "badges" }, facts),
            item.description ? h("div", { className: item.origin === "rules" ? "description muted" : "description" }, item.description) : null,
            item.hints.map((text) => h("div", { className: "hint-text" }, `ⓘ ${text}`)));
    }

    function header(main) {
        const totals = preview.totals;
        const problems = preview.models.reduce((all, model) => all.concat(model.error ? [`${model.file}: ${model.error}`] : model.problems.map((text) => `${model.file} ${text}`)), []);
        return h("header", {},
            h("h1", {}, main.title),
            h("div", { className: "meta" }, [main.id, main.version ? `version ${main.version}` : ""].filter(Boolean).join(" · ")),
            main.description ? h("p", { className: "description" }, main.description) : null,
            h("div", { className: "status" },
                problems.length ? h("span", { className: "status-problems" }, `⚠ ${plural(problems.length, "problem")}`) : h("span", { className: "status-valid" }, "✓ Valid Thing Model"),
                totals.hints ? h("span", { className: "status-hints", title: "Shown as blue hints in the JSON; use the lightbulb to apply or dismiss them" }, `ⓘ ${plural(totals.hints, "hint")}`) : null,
                h("span", {}, `${plural(totals.properties, "property", "properties")} · ${plural(totals.components, "component")}`)),
            problems.length ? h("details", { className: "problems" }, h("summary", {}, "Show problems"), h("ul", {}, problems.map((text) => h("li", {}, text)))) : null);
    }

    function map(selected) {
        if (preview.models.length < 2) { return null; }
        const node = (model) => h("button", { className: model.file === selected.file ? "node selected" : "node", onclick: () => save({ model: model.file }) },
            h("strong", {}, model.title),
            h("span", { className: "meta" }, `${model.role === "main" ? "main model" : `component ${model.instanceName}`} · ${model.error ? "not readable" : plural(model.cards.length, "property", "properties")}` +
                (model.hints ? ` · ● ${model.hints}` : "")));
        const [main, ...components] = preview.models;
        return h("nav", { className: "map", "aria-label": "Models of this device type" }, node(main), h("span", { className: "edge" }), h("div", { className: "components" }, components.map(node)));
    }

    function render() {
        if (!preview) { return; }
        const main = preview.models[0];
        const selected = preview.models.find((model) => model.file === state.model) || main;
        const all = preview.models.reduce((list, model) => list.concat(model.cards), []);
        const copilot = all.some((item) => item.origin === "copilot");
        const filter = filters.find(([id]) => id === state.filter) || filters[0];
        const shown = selected.cards.filter(filter[2]);
        const chip = ([id, label, test]) => h("button", { className: id === filter[0] ? "chip on" : "chip", "aria-pressed": id === filter[0] ? "true" : "false",
            onclick: () => save({ filter: id }) }, `${label} ${all.filter(test).length}`);
        const content = [header(main), map(selected)];
        if (preview.notes) {
            content.push(copilot ? h("p", { className: "hint" }, "Copilot confidence = how sure Copilot was about a property's title, description and unit. Check the low ones first.") : null,
                h("div", { className: "filters" }, h("span", { className: "meta" }, "Show:"), chip(filters[0]),
                    copilot ? [h("span", { className: "meta" }, "Copilot confidence:"), filters.slice(1, 4).map(chip)] : null,
                    h("span", { className: "meta" }, "Other:"), filters.slice(4).map(chip)));
        }
        content.push(h("p", { className: "meta" }, `Showing ${selected.role === "main" ? "the main model" : `component ${selected.instanceName}`} (${selected.file})` +
            (filter[0] !== "all" ? ` · ${filter[1]} only` : "") + ". Select a property to show it in the JSON."));
        if (selected.error) { content.push(h("p", { className: "error" }, selected.error)); }
        for (const [source, label, explanation] of groups) {
            const cards = shown.filter((item) => groupOf(item.source) === source);
            if (!cards.length) { continue; }
            content.push(h("section", { "aria-label": label }, h("h2", { title: explanation }, label, h("span", { className: "count" }, cards.length),
                h("span", { className: "meta" }, explanation)), h("div", { className: "cards" }, cards.map((item) => card(selected, item)))));
        }
        if (!selected.error && !shown.length) { content.push(h("p", { className: "hint" }, selected.cards.length ? "No properties match this filter." : "This model has no properties.")); }
        app.replaceChildren(...content.filter(Boolean));
    }

    window.addEventListener("message", (event) => {
        if (event.data && event.data.type === "preview") {
            preview = event.data.preview;
            render();
        }
    });
    send({ type: "ready" });
})();

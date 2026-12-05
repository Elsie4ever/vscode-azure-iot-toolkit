## Prerequisites
* Latest [Visual Studio Code](https://code.visualstudio.com/)
* [Node.js](https://nodejs.org/) 20.x
* VS Code 1.90 or later (required for the stable language model API)

## Setup
1. Fork and clone the repository
2. `cd vscode-azure-iot-toolkit`
3. Install the dependencies: `npm install`
4. Open the folder in VS Code
5. Install the ESLint extension (recommended)
6. Press `F5`. Go!

## Test
Run `npm run compile`, `npm run lint`, and `npm test` before submitting Pull Requests.
WoT core tests also run without an extension host:
`npx mocha --ui tdd "out/test/wot/**/*.test.js"`.
Run `npm run webpack` then `npm run test:wot` for the focused WoT extension-host
suite (uses a temporary workspace and VS Code user-data directory and an injected LM, not real Copilot).
Set `VSCODE_EXECUTABLE_PATH` to an installed VS Code executable to test offline;
otherwise the runner downloads VS Code via `@vscode/test-electron`.
The WoT core in `src/wot/core` must not import `vscode`.

### DO import and generation checkpoint

After compilation, the DO tests compare **all five complete contract tables**
against the supplied Python-reference goldens for ThermoPro, sanitized raw IoT Hub,
and mixed synthetic Observations. Local metadata is deliberately outside that contract.
The host tests exercise both import paths, numbered outputs, per-root settings and
live DO JSON schema diagnostics without real service or Copilot access.

```powershell
node tools\wot\generate-do-sample.js <new-sample.json> 42
python tools\wot\do_observation_summary.py expected <new-sample.json>
```

The seeded fixture contains 923 observations across 15 devices (2 typed), yielding
five exact shapes. The fixture generator refuses overwrites. Reference KQL is under
`tools/wot`; no live Kusto parity run has been performed by this implementation.
Use **Azure IoT Hub: Import Device Data Samples** for local summarizing or **Azure IoT Hub: Import Device Data Summary** for
five exported tables and optional sixth `fieldDynamics`. Fabric CSV names and
thousands separators are supported. A sanitized real Fabric summary is an import
and generation fixture; telemetry component headers and field dynamics have focused tests.

Core generation tests inject an LM: no real Copilot calls or credit usage.
They cover the per-part answer contract (dropped entries, repairs, failures that stop further parts,
partial answers), how descriptions are applied to the extension's own models (developer facts win,
instruction-requested additions), model validation, full-entity-ID refusal and valid fallback.
Host tests exercise summary instructions, the single data-sharing consent, output files and hint notes, code-editor model hints and
quick fixes, the Thing Model preview (finding a device type's main model from a component, one panel per device type, CSP, following
unsaved edits, jumping to a property without covering the preview), the Device Data Summary editor (default editor, CSP, message
validation, undoable include/leave-out, device-type (with title, description and model ID), instructions and
field-fact edits, sample-source recording and decision carry-over) and live
model diagnostics. Never commit raw customer exports or output summaries.

The summary editor's webview script is `resources/wot/summary-view/main.js` (plain DOM, no UI
libraries; bundled by `npm run webpack` into the ignored `scripts/` folder). Its view model is built by
`src/wot/core/summary/view.ts`, which has core tests; the developer's edits are applied by
`src/wot/core/summary/decisions.ts`, and authoring rules shared with generation live in `src/wot/core/summary/rules.ts`.
Messages between each panel and its webview (types and the parsers that validate them) are in
`src/wot/core/messages/`; change the contract there and in the page's `main.js` together. The extension host tests load the webpacked
`dist/extension`, so always run `npm run webpack` after changes and before `npm run test:wot`.

The prompt template and dataset expectations are bundled for explicit prompt experiments:
`node tools/wot/copilot-parts.js prompts <summary> <folder>` writes each part's prompt exactly as
Generate Thing Models using Copilot sends it, and `node tools/wot/copilot-parts.js check <summary> <folder>
--expectations tools/wot/bugbash-hub-2.expectations.json` checks the answers pasted back from Copilot Chat
with the extension's own checks and builds the models. Copilot Chat runs remain pending; constructed test
replies are not evidence of actual Chat behavior.
See the README for current commands/settings. The historical
[P0-P2 findings](docs/wot-poc-findings.md) will receive the full group-3 update after
the group-2 review pause. No legacy JSON-Schema authoring commands remain.

## Debugger startup diagnostics
The **Launch Extension** F5 configuration writes a local JavaScript debugger
trace to `%TEMP%\vscode-azure-iot-toolkit-f5.json`. If F5 fails before extension
logs appear, keep this trace and compare with **Ctrl+F5** (without debugging).
Traces can contain runtime values; do not commit them or share them unredacted.
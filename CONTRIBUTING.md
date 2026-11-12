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
suite (uses a temporary workspace/profile and an injected LM, not real Copilot).
Set `VSCODE_EXECUTABLE_PATH` to an installed VS Code executable to test offline;
otherwise the runner downloads VS Code via `@vscode/test-electron`.
The WoT core in `src/wot/core` must not import `vscode`.

### DO P0-P2 checkpoint

After compilation, the DO tests compare **all four complete contract tables**
against the supplied Python-reference goldens for ThermoPro, sanitized raw IoT Hub,
and mixed synthetic Observations. Local metadata is deliberately outside that contract.
The host tests exercise both import paths, numbered outputs, per-root settings and
live DO JSON schema diagnostics without real service or Copilot access.

```powershell
node tools\wot\generate-do-sample.js <new-sample.json> 42
python tools\wot\do_observation_profile.py expected <new-sample.json>
```

The seeded fixture contains 923 observations across 15 devices (2 typed), yielding
five exact shapes. The fixture generator refuses overwrites. Reference KQL is under
`tools/wot`; no live Kusto parity run has been performed by this implementation.
Use **WoT: Import Samples** to produce the extension's local profile, or
**WoT: Import Profile** for four exported tables. Review the P2 evidence before
implementing later decision, generation, conformance or export phases.
See [findings](docs/wot-poc-findings.md) for limitations and unverified experiments.

### Legacy telemetry prototype

The earlier M2 telemetry checkpoint can be reproduced locally after `npm run compile`:

```powershell
node scripts\generate-wot-telemetry-fixture.js <new-sample.jsonl> 42
node scripts\profile-wot-telemetry.js <new-sample.jsonl> <new-output.profile.json>
```

The seeded fixture produces 2,162 records: 2,160 accepted telemetry messages,
one filtered event and one non-object payload. Expect nine devices in three
groups of three. The checked-in sanitized counter fixture under
`test/wot/fixtures` produces seven accepted messages, one device and a warning
that there are no selected device data fields. Both scripts refuse overwrites.
Core tests check streaming/chunk boundaries, cancellation and limits, mapping,
statistics, grouping and versioned profile serialization. The host suite also
checks per-root settings and the bundled profile schema's live diagnostics.
Never use unsanitized customer exports as committed test fixtures; profiles
also contain device IDs and observed values and must be treated as sensitive.

For the M3-M4 user flow, launch the extension, run **WoT: Create Folders**, place
the seeded export in the samples folder, and run **Review Telemetry and Generate
Thing Models**. Change group names, move/split devices, edit inclusion/category/
enum/notes, save, reopen and re-profile; retained decisions should survive.
Generate without Copilot and verify one self-contained model per non-empty group.
Generate from a saved profile as well. A counter-only sample should not select an
LM. The host tests inject an LM to verify multiple-group output, unique absolute
IDs, sanitized prompts and unavailable/disabled/request-failure fallback without
requiring real Copilot access. Core tests cover profile-specific repair and bounds.
The webview uses bundled JavaScript/CSS (no additional bundling pipeline), a nonce
CSP, text-only rendering for sample-derived content and accessible native controls.

## Debugger startup diagnostics
The **Launch Extension** F5 configuration writes a local JavaScript debugger
trace to `%TEMP%\vscode-azure-iot-toolkit-f5.json`. If F5 fails before extension
logs appear, keep this trace and compare with **Ctrl+F5** (without debugging).
Traces can contain runtime values; do not commit them or share them unredacted.
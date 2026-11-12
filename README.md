# Azure IoT Hub

## Overview

Interact with Azure IoT Hub, IoT Device Management, IoT Edge Management, IoT Hub Device Simulation, IoT Hub Code Generation and IoT Hub Device Provisioning Service.

## Device Explorer
The [Wiki page](https://github.com/Microsoft/vscode-azure-iot-toolkit/wiki) includes a comprehensive getting started guide as well as  detailed usage instructions of the following features:

* IoT Hub management
    * Create IoT Hub
    * Select IoT Hub
    * Copy IoT Hub Connection String
    * Generate SAS Token for IoT Hub
* Device management
    * List devices
    * Get device info
    * Create IoT device
    * Create Edge device
    * Delete device
    * Copy Device Connection String
    * Generate SAS Token for Device
* Module management
    * List Modules
    * Get Module Info
    * Create Module
    * Edit Module Twin
    * Invoke Module Direct Method
    * Copy Module Connection String
    * Delete Module
* Interact with Azure IoT Hub
    * Generate Code for C#, F#, Go, Java, Node.js, PHP, Python, Ruby or REST API
    * Send D2C message to IoT Hub
    * Monitor Built-in Event Endpoint
    * Send C2D message to device
    * Receive C2D message from IoT Hub
    * Invoke Device Direct Method
    * Edit Device Twin
    * Manage Azure IoT distributed tracing
* Interact with Azure IoT Edge (Install [Azure IoT Edge](https://marketplace.visualstudio.com/items?itemName=vsciot-vscode.azure-iot-edge) for more IoT Edge support)
    * List Modules 
    * Edit Module Twin
    * Create deployment for Single Device
    * Create Deployment at Scale
* Endpoints management
    * List Built-in and Custom Endpoints
    * Monitor Custom Event Hub Endpoint

### Prerequisites

1. In Explorer of VS Code, click "Azure IoT Hub" in the bottom left corner.

  ![Click Device Explorer](images/device-explorer-click.png)

2. Click "Set IoT Hub Connection String" in context menu.

  ![Set Connection String](images/set-connection-string.png)

3. An input box will pop up, then enter your IoT Hub Connection String (It is one-time configuration, and please make sure it is **IoT Hub Connection String** not **Device Connection String**. The format is `HostName=<my-hub>.azure-devices.net;SharedAccessKeyName=<my-policy>;SharedAccessKey=<my-policy-key>`).

  ![Enter Connection String](images/enter-connection-string.png)

4. The devices list will be shown.

  ![Device Explorer](images/device-explorer.png)

### Sign in to Azure

Instead of copying and pasting to set IoT Hub Connection String, you could sign in to Azure to select IoT Hub from your Azure Subscription.

1. Click "Select IoT Hub" in context menu.

  ![Select IoT Hub](images/select-iot-hub.png)

2. If you have not signed in to Azure, a pop-up will show to let you sign in to Azure.
3. After you sign in, your Azure Subscription list will be shown, then select an Azure Subscription.
4. Your IoT Hub list will be shown, then select an IoT Hub.
5. The devices and endpoints list will be shown.

  ![IoT Hub Explorer](images/iot-hub-explorer.png)

## Device Provisioning Service Explorer

1. Open "Azure" view on the Activity Bar, and expand "IOT HUB DEVICE PROVISIONING SERVICE".

![DPS Explorer](images/dps-explorer.png)

2. If you're not signed in, click "Sign in to Azure..." to sign in.

3. Expand one subscription to start exploring your device provisioning services.


## Code Generation

![Code Generation](images/code-generation.gif)

## Code Snippets

| Trigger | Content |
| ---- | ---- |
| iotSendD2CMessage | Send D2C message to IoT Hub |
| iotMonitorD2CMessage | Monitor D2C message for IoT Hub |
| iotSendC2DMessage | Send C2D message to device |
| iotMonitorC2DMessage | Monitor C2D message from IoT Hub |
| iotCallDirectMethods | Send direct methods to device |
| iotReceiveDirectMethods | Receive direct methods from IoT Hub |

![Snippet](images/snippet.gif)

> After code snippet is created, you need to install corresponding npm package (e.g. [azure-iot-device-mqtt](https://www.npmjs.com/package/azure-iot-device-mqtt)) to run the code snippet.
> If you want to 'Run Code' directly, you need to install [Code Runner](https://marketplace.visualstudio.com/items?itemName=formulahendry.code-runner).

## Configuration

IoT Hub Consumer Group (default is `"$Default"`):
```json
{
    "azure-iot-toolkit.iotHubConsumerGroup": "$Default"
}
```

The time span (in minutes) of monitoring D2C message before current time (default is `0`):
```json
{
    "azure-iot-toolkit.monitorD2CBeforeNowInMinutes": 0
}
```

Whether to show verbose info when monitoring messages (default is `false`):
```json
{
    "azure-iot-toolkit.showVerboseMessage": false
}
```

Whether to stringify device-to-cloud messages (default is `false`):
```json
{ 
    "azure-iot-toolkit.iotHubD2CMessageStringify": false
}
```

Whether to show IoT Hub info when IoT Hub Connection String is not set (default is `true`):
```json
{ 
    "azure-iot-toolkit.showIoTHubInfo": true
}
```

Whether to enable auto refresh of tree view (default is `false`):
```json
{ 
    "azure-iot-toolkit.treeViewAutoRefreshEnable": false
}
```

Time interval in seconds for tree view auto refresh, auto refresh has to be enabled for it to work. (default is `60`):
```json
{ 
    "azure-iot-toolkit.treeViewAutoRefreshIntervalInSeconds": 60
}
```

## Resources
- [Channel 9 video: Walkthrough of Azure IoT Hub extension](https://channel9.msdn.com/Shows/Internet-of-Things-Show/Azure-IoT-Toolkit-extension-for-Visual-Studio-Code)
- [Channel 9 video: What's new in the IoT Hub extension for VS Code](https://channel9.msdn.com/Shows/Internet-of-Things-Show/Whats-new-in-the-IoT-Toolkit-extension-for-VS-Code)
- [Create an IoT hub using the IoT Hub extension for VS Code](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-create-use-iot-toolkit)
- [Use Azure IoT Hub extension to send and receive messages between your device and IoT Hub](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-vscode-iot-toolkit-cloud-device-messaging)
- [Use Azure IoT Hub extension for device management](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-device-management-iot-toolkit)
- [Quickly build your Azure IoT application with Node.js, Python or REST API](https://devblogs.microsoft.com/iotdev/azure-iot-toolkit-1-2-0-quickly-build-your-azure-iot-application-in-vs-code-with-node-js-python-or-rest-api/)
- [Azure IoT Hub extension supports C#, Go, Java, Node.js, PHP, Python and Ruby to develop Azure IoT application in VS Code](https://devblogs.microsoft.com/iotdev/azure-iot-toolkit-supports-c-go-java-node-js-php-python-and-ruby-to-develop-azure-iot-application-in-vs-code/)
- [Use VS Code as IoT Hub Device Simulator](https://blogs.msdn.microsoft.com/iotdev/2018/07/12/use-vs-code-as-iot-hub-device-simulator-say-hello-to-azure-iot-hub-in-5-minutes/)
- [Use VS Code to call Azure IoT Hub REST APIs](https://blogs.msdn.microsoft.com/iotdev/2018/07/19/call-azure-iot-hub-rest-apis-in-vs-code/)
- [Create and control an IoT device connected to an IoT hub (Node.js)](https://github.com/Microsoft/vscode-azure-iot-toolkit/wiki/Quickstart-Node.js)
- [Create and control an IoT device connected to an IoT hub (.NET)](https://github.com/Microsoft/vscode-azure-iot-toolkit/wiki/Quickstart-.NET)
- [Handy Tool When You Develop With Azure IoT](https://blogs.msdn.microsoft.com/iotdev/2017/09/01/handy-tool-when-you-develop-with-azure-iot/)
- [Azure IoT Hub extension for Visual Studio Code generally available for managing Azure IoT Hub and Devices with ease](https://blogs.msdn.microsoft.com/iotdev/2018/06/30/azure-iot-toolkit-for-visual-studio-code-generally-available-for-managing-azure-iot-hub-and-devices-with-ease/)

## ❤️ Contributors

Thanks to all the [contributors](https://github.com/Microsoft/vscode-azure-iot-toolkit/graphs/contributors)!



## Data/Telemetry
This project collects usage data and sends it to Microsoft to help improve our products and services. Read our [privacy statement](http://go.microsoft.com/fwlink/?LinkId=521839) to learn more. 
If you don’t wish to send usage data to Microsoft, you can set the `telemetry.enableTelemetry` setting to `false`. Learn more in our [FAQ](https://code.visualstudio.com/docs/supporting/faq#_how-to-disable-telemetry-reporting).
# WoT Thing Model authoring (prototype)

## DO Observation workflow (P0-P2 checkpoint)

The current prototype imports and profiles **Digital Operations Observations**.
It does not connect to IoT Hub, ADR, DPS, AIO or Eventhouse to acquire data.

1. Run **WoT: Create Folders**.
2. Export selected rows from the Eventhouse table written by the Fabric accelerator.
   Run **WoT: Import Samples**, selecting JSON arrays or JSONL/NDJSON files.
   Supported records are Eventhouse `{ data, headers, user_headers }` rows,
   bare DO Observations, or raw IoT Hub `{ headers, payload }` telemetry envelopes
   as a fallback. Every observation must identify its device.
   Files outside the workspace are allowed; choose the receiving workspace folder.
3. Alternatively, run **WoT: Import Profile**. Select a combined JSON object with
   `overview`, `fieldReport`, `entityShapes`, `components`, Kusto REST `Tables`
   JSON, or four CSV/JSON result files. Include empty tables; name a separate
   empty JSON table file after its table (for example `components.json`).
4. Review the saved `*.do-profile.json` document: four shared tables, local evidence
   and warnings. Saving uses numbered copies rather than overwriting prior profiles.
   JSON validation works offline; incorrect table values receive editor diagnostics.

Local profiling unions all observed reported/desired twin patches **per device**
before grouping identical shapes. Related shapes are hints, **never auto-merged**.
Typed devices remain evidence; they are not treated as untyped assignment targets.
Components are identified from `__t: "c"` markers; nested objects are the agreed
default for later model generation, pending Fabric submodel interoperability checks.
Headers, Eventstream columns and `$` twin metadata are excluded from data fields.
Device identities and sampled values remain in the local profile: do not commit
customer samples or profiles, and review them before sharing.

Resource-scoped settings:
- `azure-iot-toolkit.wot.maxObservationsPerFile`: **1000** input records per file.
  Truncation is flagged and marks membership incomplete.
- `azure-iot-toolkit.wot.relatedShapeThreshold`: **0.8** minimum related-shape overlap.
- `azure-iot-toolkit.wot.samplesFolder` / `.profilesFolder` / `.modelsFolder`:
  output locations. Explicit `.modelsFolder` overrides the older `.modelFolder` alias.

Fewer than 100 observations is flagged. Profile-only imports have sampled device
IDs, **not complete membership**; complete assignment export will require additional
membership input. Each imported table file is limited to 20 MiB; local streaming
also has explicit total-record, field, device, cardinality and shape limits.

**Paused at P2 for profile review.** DO decisions, model generation, suggestion
ledgers, patch-aware conformance and immutable model/assignment export are not
implemented in this workflow yet. No Copilot request is made by either import command.
See [checkpoint findings](docs/wot-poc-findings.md) for verified evidence and open questions.

## Legacy telemetry-first workflow (M1-M4)

The following describes the earlier profile prototype, retained for compatibility.
Its `*.profile.json` format and auto-grouping semantics are **not** the DO contract.
Do not use the legacy review/generation commands for DO imports.

Run **WoT: Create Folders** to create `wot/samples`, `wot/profiles`, and
`wot/models`. The `azure-iot-toolkit.wot.samplesFolder`, `.profilesFolder`, and
`.modelFolder` settings resolve per workspace folder. The command offers to
add the samples folder to that root's `.gitignore`, but does so only with
explicit consent. Existing README and ignore entries are preserved.
Samples and profiles may contain customer data; review before sharing or committing.
Default sample folders activate via `workspaceContains:wot/samples/*`.
The existing JSON Schema commands remain available during this transition.
### Using telemetry samples

1. Put a JSON/JSONL export in the samples folder, then right-click it (or the
   samples folder) and run **WoT: Review Telemetry and Generate Thing Models** from the palette.
   The command palette also accepts the active sample/profile, or opens a picker
   when no suitable file is active. Samples outside the workspace can be selected;
   choose the workspace that should receive the profiles and models.
2. Local profiling shows cancellable progress, then opens **Review telemetry**.
   Review counts, warnings, device types, types/presence/ranges and field suggestions.
   Rename groups; expand **Manage devices** to merge, split or move devices.
   Choose included fields, categories, confirmed enums, shared flags and notes.
3. **Save summary** writes to the configured profiles folder. Existing profiles
   require confirmation before replacing their contents, including unsaved edits.
   Right-click a saved profile and use the review command to reopen it. Closing
   a panel without saving discards its pending changes.
4. Choose **Generate without Copilot** or **Generate with Copilot** in the panel.
   Both save the reviewed profile first. A saved profile also has a
   **WoT: Generate Thing Models from Profile** context-menu/palette command.
   One self-contained model is written per non-empty group; shared fields are
   duplicated rather than referenced through a base model. The first model opens.
   Existing models offer **Overwrite**, **Keep both**, or cancellation.

New sample files offer **Review**, **Not now**, and **Don't ask again**, once per
file. The last choice disables `azure-iot-toolkit.wot.promptOnNewSample` for that
workspace root. Existing samples are not prompted just by opening the workspace.
No generation runs without an explicit user action.

**Re-profile samples (keep decisions)** retains group membership, names and
decisions for surviving devices/fields. Newly observed devices join new suggested
groups. Changed enum values require fresh confirmation. Manually regrouped
summaries may have conservative lower-bound cardinalities and top-value counts,
which are reported in the profile warnings.

Generation preserves nested schemas, read-only properties, observable measurements
and selected event data. Nested event fields become separate event affordances
named from their dotted paths. No writable settings or observed numeric bounds
are inferred. Empty groups are skipped; a counter-only export asks you to return
to review without calling Copilot.

Copilot receives included field summaries and the baseline only: no device-ID
lists, raw messages, transport headers or non-enum string samples. Confirmed enums
and user notes are intentionally included, so check those for sensitive content.
AI output is validated with up to two repair retries, including type preservation,
coverage, read-only/observable decisions, confirmed enums and formats. Physical
bounds are accepted only for verified domains: temperature absolute zero with
explicit Celsius/Kelvin units, relative humidity in percent, and latitude/longitude.
Other unverified bounds are flagged rather than copied from observed extrema.
Retry exhaustion still opens the best attempt with diagnostics and a report.
Unavailable/disabled Copilot is explained before local baselines are generated.
Copilot generation is not available in untrusted workspaces.

### Local telemetry profiling (M2)

The local profiler accepts a JSON array or JSON Lines containing envelopes
(`headers` with string values plus an object `payload`) or bare object payloads.
It streams records without loading the complete file into memory. Developers
can also run the CLI from the repository root after compilation:

```powershell
npm run compile
node scripts\profile-wot-telemetry.js test\wot\fixtures\counter-telemetry.json wot\profiles\counter.profile.json
node scripts\generate-wot-telemetry-fixture.js wot\samples\synthetic.jsonl 42
node scripts\profile-wot-telemetry.js wot\samples\synthetic.jsonl wot\profiles\synthetic.profile.json
```

Create the folders first. The scripts refuse to overwrite existing files.
The optional third profiler argument overrides the 10,000-record default limit.
The CLI uses core defaults, not VS Code workspace settings. VS Code resource
settings `azure-iot-toolkit.wot.maxSampleMessages`, `.groupSimilarityThreshold`
and `.envelopeMapping` are used by the review command.
The similarity threshold defaults to `0.8`; complete-link grouping prevents a
chain of similar devices merging dissimilar endpoints.

Default envelope mapping uses `cloudEvents_subject` for device identity, with
`iothub-connection-device-id` and `deviceId` fallbacks; time uses
`cloudEvents_time` or `iothub-enqueuedtime`. Only `cloudEvents_type: Telemetry`
is accepted when a type is supplied; records without a type are accepted.
CloudEvents standard headers, authentication headers, all `iothub-*` values,
and configured lookup headers are excluded. Remaining application properties
retain their original names, are profiled separately, and are excluded by default.
An envelope override replaces each supplied list, for example:

```json
"azure-iot-toolkit.wot.envelopeMapping": {
  "deviceIdHeaders": ["custom-device-id"],
  "acceptedMessageTypes": ["Telemetry", "CustomTelemetry"]
}
```

An empty `acceptedMessageTypes` list accepts every message type. Numeric or
boolean header strings are inferred conservatively; leading-zero and unsafe
integer strings remain strings. Missing device IDs stay in one separate
unidentified group, never mixed with known devices.

Versioned `*.profile.json` files have an offline JSON Schema. They preserve
per-device, overall and suggested-group summaries plus editable `include`,
`category`, `enumConfirmed`, `shared` and `notes` decisions. The JSON editor
offers validation and IntelliSense. Use the review command on a saved profile to
edit these decisions in the panel, or generate directly from the profile.

Statistics and safety limits:

- Presence uses accepted messages and identified devices in the relevant
  scope as denominators. Missing device identities are not counted as devices.
  `/0` represents every array item; observations count items while message
  presence counts each message only once.
- Numeric extrema describe the sample, **not device/schema bounds**.
  Integer/number mixtures are compatible; genuinely different types are flagged.
  Constant, enum and rare-event flags are suggestions. Enums require explicit
  confirmation; writable settings are never inferred from observations.
- Each field retains at most 64 distinct primitive values and 8 displayed string
  values. Strings longer than 256 characters are not retained. Capped distinct
  counts are lower bounds; top values are not guaranteed global heavy hitters,
  and group counts may be lower bounds when device summaries were capped.
- Defaults bound processing to 10,000 records, 1,048,576 characters per record,
  1,024 device streams (including the unknown bucket), 4,096 paths, 50,000
  field/device pairs, 32 nesting levels and 128 distinct device field sets.
  Exceeding structural limits fails explicitly; the message cap produces a
  truncation warning. One lookahead record determines whether input was truncated.

Profiling makes no AI calls and sends no sample content over the network.
Profiles still contain device IDs and observed values: keep them local and
review carefully before sharing. Shared fields are candidates for review;
the planned generator will duplicate them into self-contained models, rather
than creating external base-model references.

Requires VS Code 1.90 or later. Run **WoT: Create Schema Folder** to create
`wot/schemas` and `wot/models` in the selected workspace folder. These paths
can be changed per workspace folder with `azure-iot-toolkit.wot.schemaFolder`
and `azure-iot-toolkit.wot.modelFolder`; paths must remain workspace-relative.

Thing Models use `*.tm.json`. The bundled official W3C schema provides offline
validation, completion, and hover immediately on open. See
[schema attribution](resources/wot/NOTICE.txt).
This prototype authors Thing Models only, not Thing Descriptions or TM-to-TD output.
Each generation supplies a fresh, unique absolute model ID (`urn:uuid:<UUID>`)
in both Copilot and non-Copilot output. The converter keeps this caller-supplied
ID deterministic, and Copilot must preserve it. Even if repair retries are
exhausted, the saved model retains the baseline ID. Regenerating a model creates
a new ID; retain the previous ID manually when updating an already registered model.
For older generated files without an ID, add a unique absolute `id` (for example
`"id": "urn:example:thermostat"`) or regenerate before uploading.

Thing Models also receive live **WoT** error diagnostics on open, save, and
while editing (debounced by 300 ms). Missing or invalid absolute IDs produce
red squiggles and Problems entries; a missing ID is highlighted at the opening
brace, and an invalid ID is highlighted at its value. This is an uploader
compatibility rule, not a change to the bundled official W3C schema.
The same live pass checks the TM schema, context, and type. Unrelated JSON
files are not checked. Fixes clear the errors without regenerating the model.

Save a draft-07 or 2020-12 JSON Schema in the schema folder. With that file
active, run **WoT: Generate Thing Model (without Copilot)**. The deterministic
converter opens `<modelFolder>/<schema-name>.tm.json` and offers a conversion
report. Existing output prompts for overwrite or a numbered copy.
Known measurements become observable read-only properties, state is read-only,
settings are writable, and `alertActive` becomes an `alert` event. Asset and
message metadata are suggested omissions, recorded in the report. Unknown
fields stay read-only and are flagged for review. Units use plain strings.
Local references are inlined; recursive or remote references and unsupported
keywords are reported for manual review. No remote schema is fetched.

## Generate using Copilot

Creating or saving a JSON Schema in the schema folder offers **Generate Thing
Model using Copilot?** once per file. Choose **Generate Thing Model** to send
the schema and deterministic baseline to Copilot. The same flow is available
from the file's Explorer context menu, editor title menu, and CodeLens.
Only JSON Schemas inside the configured schema folder are eligible.

Generation is cancellable and validates the response against the bundled
schema, source-field coverage, model ID, and baseline types (including nested fields).
Output is self-contained properties and event data; AI-added actions and
referenced definitions are reported as unsupported.
It allows at most two repair retries. If problems remain, the best parseable
attempt is still opened with generation warnings in Problems and a **View
report** action. If every response is malformed, the baseline is opened with
an explicit warning instead. Dropped-field explanations stay in the report,
not in the saved model. Generation warnings clear when the output is edited;
the built-in JSON schema diagnostics continue to work.

Copilot requires model access and consent. When unavailable, the extension
explains the failure and offers the non-Copilot baseline; it does not silently
substitute one. Set `azure-iot-toolkit.wot.ai.enabled` to `false` to hide Copilot
entries. **Don't ask again** disables
`azure-iot-toolkit.wot.promptOnNewSchema` for that workspace folder. **Not now**
or dismissing the prompt suppresses repeat prompts for that file.
No generation runs automatically, and telemetry never includes schema/model
content. Templates, composition, reference resolution and live hub capture remain
deferred beyond the M4 checkpoint.

The default schema folder has a narrow `workspaceContains:wot/schemas/*.json`
activation event. Custom schema folders rely on another activation trigger
(including this extension's existing startup activation or a WoT command).

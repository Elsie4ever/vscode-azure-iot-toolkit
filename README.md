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

## DO Observation workflow (groups 1-2 checkpoint)

The current prototype imports and summarizes **Digital Operations Observations**.
It does not connect to IoT Hub, ADR, DPS, AIO or Eventhouse to acquire data.

1. Run **Azure IoT Hub: Create Thing Model Folders**, or right-click a folder in the Explorer and
   choose it there to create `samples`, `summaries` and `models` inside that folder (the
   `samplesFolder`, `summariesFolder` and `modelsFolder` settings are updated to point there).
2. Run **Azure IoT Hub: Import Device Data Samples** from the Command Palette. The **Get device data**
   page starts with **Before you start**: the export query reads the `data`, `headers` and
   `user_headers` columns that the Azure IoT accelerator workload for Fabric Real-Time
   Intelligence writes (the page links to it); IoT Hub messages routed to an Eventstream by
   other means don't have these columns yet. It then walks through three steps: enter your Eventhouse telemetry and device twin table names
   (remembered per workspace), the look-back days and a device limit, then **Copy export query**
   (one query reads both tables); run it in Fabric; then drop the exported CSV/JSON files on the
   page (hold Shift when dragging from the Explorer), browse for them, or **Paste copied rows**
   copied from the Fabric result grid (`Ctrl+A`, `Ctrl+C`; pasted rows are saved as a JSON Lines
   file in the samples folder). Each source shows its row count and data kinds; **Create Device
   Data Summary** imports them. Right-clicking sample files in the Explorer (**Import Device Data
   Samples**) opens the same page with the selected files already added, so you see their row
   counts and data kinds before creating the summary.
   Supported records are Eventhouse `{ data, headers, user_headers }` rows,
   bare DO Observations, or raw IoT Hub `{ headers, payload }` telemetry envelopes
   as a fallback. Every observation must identify its device. When a DO Observation's
   `entity_id` is empty (for example devices not registered in Azure Device Registry), the
   IoT Hub device ID from the row's CloudEvents subject is used, and the summary says so.
   CSV exports need a header row; for example a Fabric Eventhouse export with columns
   `data,headers,user_headers`, where each cell holds JSON text, or flattened DO Observation
   columns such as `entity_id,event_kind,event_time,payload`. Cells containing JSON objects
   or arrays are parsed; other columns stay text. Summary-table CSVs are rejected with a
   pointer to **Azure IoT Hub: Import Device Data Summary**.
   Files outside the workspace are allowed; choose the receiving workspace folder.
3. Alternatively, run **Azure IoT Hub: Import Device Data Summary**. Select a combined JSON object with
   `overview`, `fieldReport`, `entityShapes`, `components`, `messageShapes`, and
   optional `fieldDynamics`; Kusto REST `Tables` JSON; or five/six CSV/JSON result files. Include empty tables; name a separate
   empty JSON table file after its table (for example `components.json`).
4. The saved `*.data-summary.json` opens in the **Device Data Summary** visual editor
   (use **Open as Text** or *Reopen Editor With…* for the JSON). It shows the number of
   devices, how many already have a model, the device types (and components, when devices
   declare any), warnings (for example placeholder type IDs) and **coverage checks**. Each check
   says what the sample is missing, why it matters for the models, and offers the fix:
   telemetry and twin updates (devices and *1,132 sampled of 12,840 messages*, flagged below
   about 100); devices that sent no twin data (**Copy twin query for these devices** copies an
   export query for exactly those devices); a short time span (**Get exact ranges…**); files cut
   off at the per-file limit; and devices with fewer than 5 messages. **Get exact ranges…**
   copies a statistics query for the summary's numeric fields (min, max and count per device
   over all data in the window); import its CSV result (or drop it on the editor) and ranges are
   shown as *all data*, per device type too, and used when checking Copilot's physical limits.
   Drop more sample files anywhere on the editor, or **Paste rows**, to add them.
   **Add samples…** re-imports the summary's original sample files plus new ones (for example
   a separate telemetry or device-twin export) into a new summary and carries your choices
   over where fields and device types still match (re-import exact ranges afterwards). **Copy Fabric export query** copies a KQL
   query that exports a balanced sample from an Eventhouse table as CSV: up to 20 messages per
   device, data kind, component and message layout (so rare message types are kept), spread
   over the days of the window, at most 100 per device and data kind but always at least one
   per message layout, using the IoT Hub device ID when `entity_id` is empty. The
   editor has two tabs:
   - **Device types**: one card per device type (one Thing Model each) with its device and
     field counts (select the field count to see its affordances). Devices that sent exactly the same fields are grouped together; when a text
     field such as `assetType` or `model` has one value per group, that value is the
     suggested name (otherwise *Device 1*, *Device 2*, …). Devices that send the same fields
     but report different fixed values of a type field (a top-level field ending in `type` or
     `kind`, for example `assetType` = pump or compressor) are separate device types, with a
     banner saying so. Rename a card, or **Merge with**
     another device type. A device type made of several field layouts lists each layout in
     plain words (for example *1 device sending 75 fields, +1 field the others don't send:
     firmware/otaChannel*) with **Split into its own device type**. When two device types
     share 80% or more of their fields, a banner offers **Merge them** or **Keep separate**.
     Both generation commands draft exactly these device types, and Copilot may not regroup
     or rename them. **Model title, description and ID** (collapsed on each card) sets the
     main model's title, description and `id`; empty boxes show the defaults (the name or
     Copilot's title, a description from Copilot or a standard sentence, and
     `urn:<organization>:do:model:<name>:1`). A description you enter is used as given, a
     model ID must be an absolute URI used by no other device type, and component models
     derive theirs from it (`urn:contoso:models:pump:2` gives `urn:contoso:models:pump-fan:2`
     for a `fan` component). The file name still comes from the name.
   - **Affordances**: one row per field with source (**Telemetry** or **Twin**), kind
     (property, writable property, event, or **Not in model**), type, the device types that
     send it, observed range, samples and known unit, with search and device type, source and
     kind filters. A twin field the device reports and the cloud also sets (the same path in
     reported and desired properties) is one row and one writable property.
     Selecting a row opens the details panel.

   Fields that describe the message rather than the device (the message label, schema
   version, timestamp and sequence number) start as **Not in model**. Fields with more than 10,000 distinct values are
   counted up to that limit (reported as a lower bound) instead of stopping the import.
   Coverage percentages and message types are kept in the summary for Copilot and the
   rules, not shown in the editor.

   The details panel shows a field's evidence (for a field several device types send, also its
   range and samples **By device type**, since the totals mix them), **In model** (clear
   **Include in the Thing Model** to leave the field out of every device type's model; for
   a twin field this covers both reported and desired), whether a twin field is writable,
   **Model as** (**Property** or, for telemetry only, **Event**: something the device reports
   when it happens, written to the model's `events` with its type, unit and range in `data`),
   null values (telemetry that sent null shows how often and **Can be null**, on by default;
   in a twin update null removes the property, so it is counted as a removal, never a type),
   **What you know**
   (unit and meaning) and a **Preview** of the exact Thing Model property, file and JSON
   pointer that the draft without Copilot produces for each device type (or why it is left
   out). Units and meanings you enter are facts: drafts apply them as given (recorded with
   high confidence as provided by the developer), and Copilot must use them exactly.

   Device types (with their titles, descriptions and model IDs), fields left out of the model
   and field facts are saved in the file's `decisions` section (undo,
   redo and Save work as usual). Both generation commands use them: drafts without Copilot
   apply them directly, and Copilot receives them as fixed decisions and as context for its
   descriptions. Summaries saved by earlier versions with tags still open; the tags are ignored. Imports never overwrite prior summaries; they save numbered copies. Sample
   imports record the sample file locations in the summary's local metadata, which is
   never sent to Copilot.   JSON validation works offline; incorrect table values receive editor diagnostics.

Local summarizing unions all observed reported/desired twin patches **per device**
before grouping devices that sent identical fields. Similar device types are only suggested for merging, **never auto-merged**.
Type IDs remain evidence until the developer confirms a usable model exists.
Placeholder/unconfirmed types recommend creating a new model and reassigning
**all devices of the device type**, including those already carrying that ID.
Twin components come from `__t: "c"`; telemetry components come from
`user_headers.cloudEvents_iothubdtsubject` (or the raw IoT Hub header).
Components become separate Thing Models linked by `tm:submodel`.
Other headers, Eventstream columns and `$` twin metadata are excluded from data fields.
Device identities and sampled values remain in the local summary: do not commit
customer samples or summaries, and review them before sharing.

Resource-scoped settings:
- `azure-iot-toolkit.wot.maxObservationsPerFile`: **100000** input records read per file.
  Truncation is flagged and marks membership incomplete.
- `azure-iot-toolkit.wot.maxObservationsPerDevice`: **100** observations kept per device,
  data kind (telemetry or twin) and component. Whole files are read, so devices that appear
  rarely or only near the end of a file are still represented; skipped extra observations
  are reported.
- `azure-iot-toolkit.wot.relatedShapeThreshold`: **0.8** minimum related-shape overlap.
- `azure-iot-toolkit.wot.samplesFolder` / `.summariesFolder` / `.modelsFolder`:
  output locations. The singular `.modelFolder` alias and schema-flow settings are retired.
- `.organization`, `.confirmedTypes`: generation context.
  Confirm a type only when its usable model is registered in ADR or available as a file.
- `.includeDeviceNames`: short sampled names in prompts, **off** by default.
- `.ai.enabled`: optional Copilot generation in trusted workspaces.

Fewer than 100 observations is flagged. Summary-only imports have sampled device
IDs, **not complete membership**; complete assignment export will require additional
membership input. Each imported table file is limited to 20 MiB; local streaming
also has explicit total-record, field, device, cardinality and shape limits.

## Generate and review drafts

With a device data summary active (or from the buttons in its visual editor):
- **Azure IoT Hub: Generate Thing Models (without Copilot)** creates one device type per
  exact shape, with field-name titles, rule-based classification and no units.
- **Azure IoT Hub: Generate Thing Models using Copilot** uses the optional
  **Instructions for Copilot** typed in the Device Data Summary editor (for example
  "add more properties for battery status"; saved with the summary), then asks once to confirm
  sending the device data summary: field statistics and up to 5 sample values per
  field, never full `urn:azureiot:adr:...` device IDs. Sample values of Identity and
  Metadata fields (for example `serialNumber`, `deviceId` in the payload, or a customer
  name) are sent as `(not shared)`. The built-in prompt itself is not
  shown. It includes a bundled reference example (a
  [sanitized Fabric summary](resources/wot/prompts/reference/fabric-example.data-summary.json)
  with [interpretation notes](resources/wot/prompts/reference/fabric-example.notes.md)) that
  teaches the model how to read summaries; it is not treated as user data.
  Copilot does not write the Thing Models. The extension builds them from the summary
  (structure, types, read/write flags, components, files and IDs, and the device types
  from the summary editor), and Copilot only adds meaning in short entries: a title,
  description, unit, format and category per field, a title and description per device
  type and component, suggestions, questions and,
  only when the instructions ask for
  them, extra properties. Fields are sent in parts of at most 80 (for example 249 fields
  become 4 parts), so every answer stays small; the progress notification shows the
  part and how much of the answer has arrived. Each request stops after 3 minutes. Your
  own categories, units and meanings always win over Copilot's. A part whose answer
  cannot be used is retried at most twice; after that its fields keep rule-based text and
  the notification says how many fields Copilot described. If no part works (or Copilot
  is unavailable, limited or not permitted), you get the valid deterministic draft with
  the reason in the warning.
- After generation the main model opens in the normal JSON editor, with Thing Model
  schema autocomplete and validation. All input is given up front in the Device Data
  Summary editor, so there is no separate review step: edit the model directly.
  Copilot's low-confidence guesses (units, formats, titles or descriptions Copilot was
  unsure about, and extra properties added for the instructions) and **suggestions** (ranges,
  allowed values, exclusions)
  appear as blue information hints in the model file and the Problems panel. Quick fixes
  (lightbulb) offer **Add range …**, **Add allowed values …** or **Remove this property**
  for suggestions, and **Keep this guess** / **Dismiss suggestion** to clear a hint.
  Each fix is a normal, undoable edit; a hint also disappears when you change the value.
- **Azure IoT Hub: Open Thing Model Preview to the Side** (preview button in the editor title of any
  `*.tm.json`, or right-click the file) shows the whole device type beside the JSON: a
  small map of the main model and its linked component models (click one to show it),
  then one card per data field, nested fields included, grouped by where the data came
  from (**Telemetry**, read-only because the device sends it, and **Twin**, writable when the
  cloud can set it). Each card shows title, type,
  unit, range, read-only or writable, description, open hints and a badge saying who
  described it: **Copilot confidence: high / medium / low** (how sure Copilot was about
  the title, description and unit), **Your input** (from the summary editor) or **Not
  described by Copilot**. Filter by confidence to check the low ones first. The header
  shows validation problems and the hint count. The preview follows unsaved edits, and
  selecting a card selects that property in the JSON.

Draft models go to `modelsFolder` (main and component `*.tm.json` only). The notes
(Copilot's confidence and reasons, suggestions, and each property's data source) are kept
separately in the workspace's hidden `.wot/review` folder; resolved hints are removed from
them, and the preview keeps reading the rest.
Existing draft files are never overwritten or merged: each generation starts fresh from the
summary (a first draft to finish in the code editor). When the models folder already has
drafts with the same names, you're offered a new sibling folder (for example `models-2`);
its review notes are kept separately, so earlier drafts keep their hints. Ranges observed in the samples are evidence, not limits,
so they are never written as `minimum`/`maximum`. Only a physical or definitional limit
that Copilot is highly confident about (for example percent 0 to 100), that contains every
observed value and is not simply the observed range, is written into the model; other ranges
and all other constraints (`enum`, `pattern`, `const`, `default`) stay suggestions you can
apply as quick fixes.
Telemetry properties and twin properties only the device reports are read-only; only top-level properties are marked
observable (nested fields are observed through them). A twin property the cloud can set (it
appears in desired properties) is writable; when the device also reports it, the two are one
property (with a `Twin` suffix only if a telemetry field has the same name). Models carry the
WoT `@context` only, with no `@type` labels. Components use local `tm:submodel` links, not nested component objects.

Requires VS Code 1.90 or later. The bundled W3C Thing Model schema provides offline
validation; [attribution](resources/wot/NOTICE.txt) remains available. Live **WoT**
diagnostics flag missing/invalid absolute IDs with red squiggles and are debounced
while editing. No import sends data to Copilot, no generation runs automatically,
and no sample/model content is sent to extension telemetry.

**Paused after group 2.** Patch-aware conformance,
immutable identity/export and device-assignment manifests are deferred.
The JSON-Schema authoring flow and its commands/settings are retired.
Re-import older four-table summaries to obtain the current five-table contract.
The [P0-P2 findings](docs/wot-poc-findings.md) are a historical checkpoint;
the complete real-data findings refresh is deferred to group 3.

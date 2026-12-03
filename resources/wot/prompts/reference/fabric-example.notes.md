This is a worked example from a sanitized Fabric export of real IoT Hub devices. It is NOT the developer's data.
Use it only to learn how summary tables relate to real device behavior. Its shapes are labeled R1, R2, ... so they
cannot be confused with the developer's S1, S2, ... shapes.

Rules for using this example:
- Never copy its fields, components, device types, names, counts or type IDs into the output. Describe only the
  developer's fields, by their ids (F1, F2, ...); the example's ids (RF1, RF2, ...) are never valid answers.
- The developer's data may look nothing like this: other device types, several device types, no components,
  telemetry only, or twin only. Interpret it independently.

What the example teaches:
- One device type, several message types. The same 5 devices send three measurement MESSAGE TYPES: the main
  message, one with `Component` thermostat and one with powerModule. Every measurement field therefore has about
  33 % ObservationCoveragePct but 100 % EntityCoveragePct. Low observation coverage with full entity coverage means
  "sent in a separate message", not "optional" or "a different device". Separate message types do not, by
  themselves, mean separate device types.
- Components. `thermostat/fanSpeed` is listed under COMPONENTS for Source measurement, so `thermostat` is a
  component: the field becomes property `fanSpeed` of a separate thermostat component Thing Model. Compare
  `gpsLocation/lat`: `gpsLocation` is not in COMPONENTS, so it is a nested object property of the main model.
- Partial twin patches. The lifecycle MESSAGE TYPES show one patch type containing only `powerModule`, one with the
  root fields plus `thermostat`, and a one-off start-up report without the "last known" fields. The device shape R1
  is the union across all patches; do not derive device types from single patches.
- Integers and ranges. `thermostat/fanSpeed` has IntegerOnly true, so the property type is `integer`. Its observed
  0-100 range is sample evidence: it may suggest a percentage, but that is an interpretation (give it a confidence and
  alternatives, such as RPM steps); the range itself is at most a suggestion.
- Date-times. `timestamp`, `lastCalibrated`, `warrantyExpiry` and others are ObservedType datetime because Kusto
  parses ISO strings; the extension models them as `string` with `format`. Date-only values (such as an expiry date)
  appear as midnight. `timestamp` in each telemetry message describes the message
  itself (message-metadata).
- Placeholder type IDs. Two devices carry `urn:example:ThermoProX200`, a placeholder, not a usable model; it says
  nothing reliable about what the device is.
- Business metadata. Reported fields such as `customerName`, `assetTag` and `serialNumber` are metadata or identity,
  not device behavior; classify them and suggest (not apply) exclusion where appropriate.

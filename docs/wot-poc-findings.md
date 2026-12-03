# WoT DO Observation P0-P2 findings

> Historical checkpoint captured in `ff1f592`. The groups 1-2 update supersedes
> the defaults below; see the README for the current DO-only flow. The full
> real-Fabric-data findings and decisions refresh is deferred to group 3.

## Implemented and verified

- Local, streaming Eventhouse `data` rows, bare DO JSON/JSONL and raw IoT Hub
  fallback ingestion; no new direct service acquisition calls.
- Four-table contract equality with the supplied Python reference for all three
  committed sanitized/synthetic fixtures, not just selected counts.
- ThermoPro: 100 observations, 5 devices, 2 typed / 3 untyped, one 22-field
  device-wide shape and two components. Alternating partial patches do not split
  devices into artificial shapes; field observation coverage is 50%.
- Mixed synthetic: 923 observations, 15 devices, 2 typed / 13 untyped, five
  separate shapes. Common welding `isOnline` evidence makes the base/new-firmware
  shapes overlap at 4/5 = 0.8; these remain separate. Type conflict and sparse
  device warnings are retained.
- Raw fallback: 42 observations, one untyped device and three measurement fields;
  small-sample and measurement-only warnings.
- CSV/JSON and Kusto REST-shaped result import, including empty component tables,
  numeric/boolean/array decoding, bounded sample values and incomplete-membership
  provenance. Imported full-membership claims are discarded.
- Real VS Code host tests exercise import/save/open, no-overwrite copies,
  per-root settings, the legacy model-folder alias, and offline DO schema diagnostics.
  DO documents do not receive the old telemetry summary schema.

## Contract details and limits

- The copied reference coerces ISO strings to Kusto `datetime`; values are UTC
  strings with seven fractional digits and Python-compatible microsecond precision.
  Invalid calendar dates are not accepted as date-format evidence.
- The reference's source/path/type signatures and depth-three traversal are retained.
  Arrays are leaves. No automatic related-shape merge is performed.
- Sample entity lists (at most five) are not complete membership. Local untruncated
  sample summaries retain observed membership, not a claim about the full fleet.
  Any truncation and every summary-only import marks membership incomplete.
- Summary import limits each file to 20 MiB. Streaming summarizing defaults to 1000
  records per file and has hard limits of 100000 total records, 4096 entities,
  4096 fields, 50000 field/entity pairs, 10000 distinct values per field and
  128 shapes for pairwise related comparisons. Resource excess is an error.
- Distinct sample strings are tracked by SHA-256 digest to bound retained customer
  text; at most five samples per field are retained. Values over 4096 characters
  are omitted from sample displays with an explicit warning.
- JavaScript cannot retain the lexical JSON distinction between `22` and `22.0`;
  integer-only evidence uses numeric integrality. The reference signature syntax
  is ambiguous for delimiter-bearing field names; escaping/interoperability remains
  unresolved, not a newly invented extension contract.
- Imported aggregate tables cannot reconstruct per-device sequences or formats.
  Missing local evidence is explicitly noted rather than invented.

## User-approved defaults

- Components default to nested object properties until Fabric submodel support
  and interoperability are confirmed.
- Later assign-existing-type without a model is manifest-only; conformance must
  be marked unchecked.
- Later models use TD 1.1 context and absolute versioned identities in the
  `urn:<org>:do:model:<name>:<version>` form, retaining the existing prefix default.
  Reported and measurement data default to read-only and observable properties.
- These are prototype defaults, not independently confirmed cross-team standards.

## Not yet verified or implemented

- No real DO measurement sample is available. Mixed measurements are synthetic;
  raw fallback uses sanitized input.
- Reference KQL and Python are bundled, but this implementation has not executed
  a live Kusto/Fabric cluster parity run. Reference comments about Fabric behavior
  are reference-author evidence, not an independent verification by this prototype.
- The generation prompt is a draft artifact only. Copilot Chat experiments,
  suitability of proposals and cross-team prompt review have not been performed.
- P3-P8 DO decisions, deterministic/AI generation, suggestion ledgers, model tree,
  patch-aware conformance, immutable export, assignment manifests and DPS snippets
  remain deferred. Existing legacy generation is not the new DO implementation.

**Checkpoint:** pause after P2 to review the resulting summaries before proceeding.

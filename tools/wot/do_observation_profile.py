"""Profile DO Observation samples for Thing Model generation.

Commands
  kql <sample.json> [output.kql]        Ready-to-run KQL with the sample inlined (runs on any Kusto engine).
  kql-table <TableName> [output.kql]    Same queries against an Eventhouse table with a dynamic `data` column.
  expected <sample.json> [output.json]  Compute the expected query results locally (for checking and as a static profile).

Accepted sample rows
  - Eventhouse/Eventstream export rows: {"data": <DO Observation>, "headers": ..., "user_headers": ...}
  - bare DO Observations: {"entity_id": ..., "payload": {"value": ...}, ...}
  - raw IoT Hub envelopes: {"headers": {"cloudEvents_subject": ...}, "payload": {...}} (mapped to DO Observations)

The inlined sample keeps only DO Observation fields; Eventstream columns, envelope headers and `$`-prefixed
twin metadata are removed.
"""
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

DO_FIELDS = ("entity_id", "entity_type_id", "event_time", "event_kind", "contract_version", "schema_id",
             "schema_version", "group_context_id", "sequence_id")
COMPONENT_MARKER = "__t"
MAX_DEPTH = 3
# Kusto's JSON parser turns ISO 8601 date and date-time strings into datetime values (confirmed on Fabric results).
ISO_DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$")

PROFILE_QUERY = r"""// Results: (1) overview by event kind, (2) field report, (3) entity shapes, (4) Plug and Play components.
// Twin change events (event_kind "lifecycle") are profiled under properties.reported / properties.desired;
// other event kinds under payload.value. Keys starting with "$" are ignored. Nested objects are expanded to 3 levels.
let IncludeTypedInFieldReport = true;
let Observations = materialize(
    RawTelemetryTable
    | extend Body = todynamic(data)
    | extend ObservationBatch = iff(gettype(Body) == "array", Body, pack_array(Body))
    | mv-expand Observation = ObservationBatch
    | extend
        EntityId = tostring(Observation.entity_id),
        EntityTypeId = tostring(Observation.entity_type_id),
        EventKind = tostring(Observation.event_kind),
        Value = todynamic(Observation.payload.value)
    | where isnotempty(EntityId)
    | project EntityId, EntityTypeId, EventKind, Value);
let Roots = materialize(
    Observations
    | extend Sections = iff(EventKind == "lifecycle",
        pack_array(
            bag_pack("source", "reported", "root", Value.properties.reported),
            bag_pack("source", "desired", "root", Value.properties.desired)),
        pack_array(bag_pack("source", EventKind, "root", Value)))
    | mv-expand Section = Sections
    | extend Source = tostring(Section.source), Root = Section["root"]
    | where gettype(Root) == "dictionary"
    | project EntityId, EntityTypeId, Source, Root);
let Level1 =
    Roots
    | mv-expand Key = bag_keys(Root) to typeof(string)
    | where isnotempty(Key) and not(Key startswith "$")
    | project EntityId, EntityTypeId, Source, Path = Key, Node = Root[Key];
let Level2 =
    Level1
    | where gettype(Node) == "dictionary"
    | mv-expand Key = bag_keys(Node) to typeof(string)
    | where isnotempty(Key) and not(Key startswith "$")
    | project EntityId, EntityTypeId, Source, Path = strcat(Path, "/", Key), Node = Node[Key];
let Level3 =
    Level2
    | where gettype(Node) == "dictionary"
    | mv-expand Key = bag_keys(Node) to typeof(string)
    | where isnotempty(Key) and not(Key startswith "$")
    | project EntityId, EntityTypeId, Source, Path = strcat(Path, "/", Key), Node = Node[Key];
let Leaves = materialize(
    union
        (Level1 | where gettype(Node) != "dictionary"),
        (Level2 | where gettype(Node) != "dictionary"),
        Level3
    | extend RawType = gettype(Node)
    | extend ObservedType = case(
        RawType in ("long", "int", "real", "decimal", "double", "float"), "number",
        RawType == "bool", "boolean",
        RawType == "dictionary", "object",
        RawType == "array", "array",
        RawType));
let Fields = Leaves | where not(Path == "__t" or Path endswith "/__t");
let SourceTotals =
    Roots
    | where IncludeTypedInFieldReport or isempty(EntityTypeId)
    | summarize SourceObservations = count(), SourceEntities = dcount(EntityId) by Source;
let EntityInfo =
    Observations
    | summarize ObservationCount = count(), EntityTypeId = take_anyif(EntityTypeId, isnotempty(EntityTypeId)) by EntityId;
Observations
| summarize
    Observations = count(),
    Entities = dcount(EntityId),
    TypedEntities = dcountif(EntityId, isnotempty(EntityTypeId)),
    UntypedEntities = dcountif(EntityId, isempty(EntityTypeId)),
    EntityTypeIds = make_set_if(EntityTypeId, isnotempty(EntityTypeId))
  by EventKind;
Fields
| where IncludeTypedInFieldReport or isempty(EntityTypeId)
| summarize
    ObservedTypes = make_set(ObservedType),
    RawTypes = make_set(RawType),
    EntityCount = dcount(EntityId),
    ObservationCount = count(),
    DistinctValues = dcount(tostring(Node)),
    MinValue = minif(todouble(Node), ObservedType == "number"),
    MaxValue = maxif(todouble(Node), ObservedType == "number"),
    SampleValues = make_set(tostring(Node), 5)
  by Source, Path
| join kind=inner SourceTotals on Source
| project
    Source,
    Path,
    ObservedType = strcat_array(array_sort_asc(ObservedTypes), " | "),
    IntegerOnly = array_length(set_difference(RawTypes, dynamic(["long", "int"]))) == 0,
    EntityCount,
    EntityCoveragePct = round(100.0 * EntityCount / SourceEntities, 1),
    ObservationCount,
    ObservationCoveragePct = round(100.0 * ObservationCount / SourceObservations, 1),
    DistinctValues,
    MinValue,
    MaxValue,
    SampleValues
| order by Source asc, Path asc;
Fields
| summarize Types = make_set(ObservedType) by EntityId, Source, Path
| summarize SignatureParts = make_list(strcat(Source, ":", Path, ":", strcat_array(array_sort_asc(Types), "+"))) by EntityId
| extend Shape = strcat_array(array_sort_asc(SignatureParts), "|"), FieldCount = array_length(SignatureParts)
| join kind=inner EntityInfo on EntityId
| summarize
    EntityCount = dcount(EntityId),
    UntypedEntityCount = dcountif(EntityId, isempty(EntityTypeId)),
    ObservationCount = sum(ObservationCount),
    ExistingEntityTypeIds = make_set_if(EntityTypeId, isnotempty(EntityTypeId)),
    SampleUntypedEntities = make_set_if(EntityId, isempty(EntityTypeId), 5),
    SampleTypedEntities = make_set_if(EntityId, isnotempty(EntityTypeId), 5),
    FieldCount = take_any(FieldCount)
  by Shape
| order by EntityCount desc;
Leaves
| where (Path == "__t" or Path endswith "/__t") and tostring(Node) == "c"
| extend Component = iff(Path == "__t", "(root)", substring(Path, 0, strlen(Path) - 4))
| summarize EntityCount = dcount(EntityId), ObservationCount = count() by Source, Component
| order by Source asc, Component asc"""


def strip_dollar_keys(value):
    if isinstance(value, dict):
        return {k: strip_dollar_keys(v) for k, v in value.items() if not k.startswith("$")}
    if isinstance(value, list):
        return [strip_dollar_keys(v) for v in value]
    return value


def to_observation(row):
    if isinstance(row.get("data"), dict):
        row = row["data"]
    if "entity_id" in row:
        payload = row.get("payload") or {}
        observation = {k: row.get(k) for k in DO_FIELDS if k in row}
        observation["payload"] = {
            "memberIRI": payload.get("memberIRI"),
            "memberTypeIRI": payload.get("memberTypeIRI"),
            "value": strip_dollar_keys(payload.get("value")),
        }
        return observation
    headers = row.get("headers") or {}
    entity_id = headers.get("cloudEvents_subject") or headers.get("iothub-connection-device-id")
    if not entity_id or headers.get("cloudEvents_type", "Telemetry") != "Telemetry":
        return None
    return {
        "entity_id": entity_id,
        "entity_type_id": None,
        "event_time": headers.get("cloudEvents_time") or headers.get("iothub-enqueuedtime"),
        "event_kind": "measurement",
        "payload": {"memberIRI": entity_id, "memberTypeIRI": None, "value": row.get("payload")},
    }


def load_observations(path):
    rows = json.loads(Path(path).read_text(encoding="utf-8"))
    observations = [o for o in (to_observation(r) for r in rows) if o]
    if not observations:
        sys.exit("No observations with an entity ID found.")
    return observations, len(rows) - len(observations)


def inline_source(observations):
    rows = ",\n".join(f"    dynamic({json.dumps(o, ensure_ascii=False, separators=(',', ':'))})" for o in observations)
    return f"let RawTelemetryTable = datatable(data:dynamic)\n[\n{rows}\n];"


def table_source(table):
    return (
        "let AnalysisWindow = 7d;\n"
        f"let RawTelemetryTable = {table}\n"
        "    | where todatetime(todynamic(data).event_time) > ago(AnalysisWindow);"
    )


def write(target, text):
    Path(target).write_text(text, encoding="utf-8")
    print(f"{target}  ({len(text):,} characters)")


# ---------- local mirror of the KQL, used to produce expected results ----------

def parse_iso(value):
    if not isinstance(value, str) or not ISO_DATETIME.match(value):
        return None
    text = value.replace("Z", "+00:00")
    if "." in text:
        head, rest = text.split(".", 1)
        digits = re.match(r"\d+", rest).group(0)
        text = f"{head}.{digits[:6].ljust(6, '0')}{rest[len(digits):]}"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def kql_type(value):
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "long"
    if isinstance(value, float):
        return "real"
    if parse_iso(value):
        return "datetime"
    return {dict: "dictionary", list: "array", str: "string", type(None): "null"}[type(value)]


def observed_type(raw):
    return {"long": "number", "real": "number", "bool": "boolean", "dictionary": "object"}.get(raw, raw)


def kql_tostring(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    parsed = parse_iso(value)
    if parsed:
        return parsed.strftime("%Y-%m-%dT%H:%M:%S.") + f"{parsed.microsecond:06d}0Z"
    return "" if value is None else str(value)


def leaves(root):
    stack = [(k, v, 1) for k, v in root.items() if k and not k.startswith("$")]
    while stack:
        path, node, depth = stack.pop()
        if isinstance(node, dict) and depth < MAX_DEPTH:
            stack.extend((f"{path}/{k}", v, depth + 1) for k, v in node.items() if k and not k.startswith("$"))
        else:
            yield path, node


def sections(observation):
    value = (observation.get("payload") or {}).get("value")
    kind = observation.get("event_kind") or ""
    if kind == "lifecycle":
        props = (value or {}).get("properties") or {}
        return [("reported", props.get("reported")), ("desired", props.get("desired"))]
    return [(kind, value)]


def expected(observations, include_typed=True):
    overview = defaultdict(lambda: {"Observations": 0, "Entities": set(), "Typed": set(), "Untyped": set(), "TypeIds": set()})
    entity_info = defaultdict(lambda: {"ObservationCount": 0, "EntityTypeId": ""})
    source_totals = defaultdict(lambda: {"obs": 0, "ents": set()})
    fields = defaultdict(lambda: {"types": set(), "raw": set(), "ents": set(), "n": 0, "vals": [], "nums": []})
    entity_paths = defaultdict(lambda: defaultdict(set))
    components = defaultdict(lambda: {"ents": set(), "n": 0})
    for o in observations:
        entity, type_id, kind = o["entity_id"], o.get("entity_type_id") or "", o.get("event_kind") or ""
        ov = overview[kind]
        ov["Observations"] += 1
        ov["Entities"].add(entity)
        (ov["Typed"] if type_id else ov["Untyped"]).add(entity)
        if type_id:
            ov["TypeIds"].add(type_id)
            entity_info[entity]["EntityTypeId"] = type_id
        entity_info[entity]["ObservationCount"] += 1
        in_scope = include_typed or not type_id
        for source, root in sections(o):
            if not isinstance(root, dict):
                continue
            if in_scope:
                source_totals[source]["obs"] += 1
                source_totals[source]["ents"].add(entity)
            for path, node in leaves(root):
                if path.split("/")[-1] == COMPONENT_MARKER:
                    if node == "c":
                        component = "(root)" if path == COMPONENT_MARKER else path[: -len(COMPONENT_MARKER) - 1]
                        components[(source, component)]["ents"].add(entity)
                        components[(source, component)]["n"] += 1
                    continue
                raw = kql_type(node)
                entity_paths[entity][(source, path)].add(observed_type(raw))
                if not in_scope:
                    continue
                f = fields[(source, path)]
                f["types"].add(observed_type(raw))
                f["raw"].add(raw)
                f["ents"].add(entity)
                f["n"] += 1
                text = kql_tostring(node)
                if text not in f["vals"]:
                    f["vals"].append(text)
                if raw in ("long", "real"):
                    f["nums"].append(float(node))

    shapes = defaultdict(lambda: {"ents": set(), "untyped": set(), "obs": 0, "typeIds": set(), "fieldCount": 0})
    for entity, paths in entity_paths.items():
        parts = sorted(f"{s}:{p}:{'+'.join(sorted(t))}" for (s, p), t in paths.items())
        shape = shapes["|".join(parts)]
        shape["ents"].add(entity)
        shape["obs"] += entity_info[entity]["ObservationCount"]
        shape["fieldCount"] = len(parts)
        if entity_info[entity]["EntityTypeId"]:
            shape["typeIds"].add(entity_info[entity]["EntityTypeId"])
        else:
            shape["untyped"].add(entity)

    return {
        "overview": [
            {"EventKind": k, "Observations": v["Observations"], "Entities": len(v["Entities"]),
             "TypedEntities": len(v["Typed"]), "UntypedEntities": len(v["Untyped"]), "EntityTypeIds": sorted(v["TypeIds"])}
            for k, v in sorted(overview.items())
        ],
        "fieldReport": [
            {"Source": s, "Path": p, "ObservedType": " | ".join(sorted(f["types"])),
             "IntegerOnly": f["raw"] <= {"long", "int"}, "EntityCount": len(f["ents"]),
             "EntityCoveragePct": round(100.0 * len(f["ents"]) / len(source_totals[s]["ents"]), 1),
             "ObservationCount": f["n"],
             "ObservationCoveragePct": round(100.0 * f["n"] / source_totals[s]["obs"], 1),
             "DistinctValues": len(f["vals"]),
             "MinValue": min(f["nums"]) if f["nums"] else None, "MaxValue": max(f["nums"]) if f["nums"] else None,
             "SampleValues": f["vals"][:5]}
            for (s, p), f in sorted(fields.items())
        ],
        "entityShapes": sorted(
            ({"Shape": k, "EntityCount": len(v["ents"]), "UntypedEntityCount": len(v["untyped"]),
              "ObservationCount": v["obs"], "ExistingEntityTypeIds": sorted(v["typeIds"]),
              "SampleUntypedEntities": sorted(v["untyped"])[:5],
              "SampleTypedEntities": sorted(v["ents"] - v["untyped"])[:5], "FieldCount": v["fieldCount"]}
             for k, v in shapes.items()),
            key=lambda r: -r["EntityCount"]),
        "components": [
            {"Source": s, "Component": c, "EntityCount": len(v["ents"]), "ObservationCount": v["n"]}
            for (s, c), v in sorted(components.items())
        ],
    }


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("kql", "kql-table", "expected"):
        sys.exit(__doc__)
    command, arg = sys.argv[1], sys.argv[2]
    out = sys.argv[3] if len(sys.argv) > 3 else None
    if command == "kql-table":
        write(out or "do-observation-profile.kql", f"{table_source(arg)}\n{PROFILE_QUERY}\n")
        return
    observations, skipped = load_observations(arg)
    if command == "kql":
        header = f"// Generated from {Path(arg).name}: {len(observations)} observations ({skipped} rows skipped).\n"
        write(out or str(Path(arg).with_suffix(".profile.kql")), f"{header}{inline_source(observations)}\n{PROFILE_QUERY}\n")
    else:
        write(out or str(Path(arg).with_suffix(".expected.json")), json.dumps(expected(observations), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

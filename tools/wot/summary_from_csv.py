"""Assemble a summary JSON from Fabric CSV exports of the KQL results.

Usage: python summary_from_csv.py <folder> <output.json>

Expects in <folder> (other files are ignored):
  summary-1-*.csv  overview          summary-2-*.csv  fieldReport     summary-3-*.csv  entityShapes
  summary-4-*.csv  components        summary-5-*.csv  messageShapes   summary-6-*.csv  fieldDynamics (optional)

Handles Fabric's number formatting (thousands separators) and JSON cells. The ADR namespace in entity IDs is replaced
with "contoso-plant" so the summary can be shared; build_prompt.py removes entity IDs entirely.
"""
import csv
import json
import re
import sys
from pathlib import Path

TABLES = {"1": "overview", "2": "fieldReport", "3": "entityShapes", "4": "components", "5": "messageShapes",
          "6": "fieldDynamics"}
TEXT_COLUMNS = {"Shape", "Path", "Source", "Component", "EventKind", "ObservedType", "MessageShape"}
NUMBER = re.compile(r"^-?[\d,]+(\.\d+)?$")
ADR_NAMESPACE = re.compile(r"(urn:azureiot:adr:)[^:\"]+(:)")


def convert(column, value):
    if value == "":
        return None
    if value[:1] in "[{":
        return json.loads(value)
    if value in ("true", "false"):
        return value == "true"
    if column not in TEXT_COLUMNS and NUMBER.match(value):
        number = float(value.replace(",", ""))
        return int(number) if number.is_integer() and "." not in value else number
    return value


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    folder, output = Path(sys.argv[1]), Path(sys.argv[2])
    summary = {"source": {"exportedFrom": "Fabric KQL queryset (CSV)"}}
    for file in sorted(folder.glob("summary-*.csv")):
        key = TABLES.get(file.name.split("-")[1])
        if not key:
            continue
        with open(file, encoding="utf-8-sig", newline="") as handle:
            summary[key] = [{k: convert(k, v) for k, v in row.items()} for row in csv.DictReader(handle)]
        print(f"{file.name} -> {key} ({len(summary[key])} rows)")
    missing = [t for n, t in TABLES.items() if n != "6" and t not in summary]
    if missing:
        sys.exit(f"Missing tables: {missing}")
    text = ADR_NAMESPACE.sub(r"\1contoso-plant\2", json.dumps(summary, indent=2, ensure_ascii=False))
    output.write_text(text, encoding="utf-8")
    print(f"{output}  ({len(text):,} characters)")


if __name__ == "__main__":
    main()

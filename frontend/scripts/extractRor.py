"""Read the schema v2 CSV from a bounded Zenodo archive supplied by updateRor.mjs."""
import csv
import io
import json
import sys
from zipfile import ZipFile


def extract(archive, filename):
    if len(archive.infolist()) != 2 or set(archive.namelist()) != {filename + ".csv", filename + ".json"}:
        raise ValueError("Unexpected ROR archive members")
    member = archive.getinfo(filename + ".csv")
    if member.file_size > 128 * 1024 * 1024:
        raise ValueError("Oversized ROR CSV")
    with archive.open(member) as source:
        rows = csv.reader(io.TextIOWrapper(source, encoding="utf-8", newline=""), strict=True)
        header = next(rows)
        if len(header) != len(set(header)) or len(header) > 100:
            raise ValueError("Unexpected ROR columns")
        fields = [header.index(key) for key in ("id", "status", "domains", "names.types.ror_display")]
        organizations = []
        for index, row in enumerate(rows):
            if len(row) != len(header) or index >= 350_000:
                raise ValueError("Unexpected ROR row")
            identifier, status, domains, name = (row[i] for i in fields)
            if status not in ("active", "inactive", "withdrawn"):
                raise ValueError("Unexpected ROR status")
            if status == "active" and domains:
                organizations.append([identifier, domains, name])
    return organizations


if __name__ == "__main__":
    with ZipFile(io.BytesIO(sys.stdin.buffer.read())) as release:
        json.dump(extract(release, sys.argv[1]), sys.stdout)

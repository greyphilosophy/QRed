"""Check the Go-selected module tree against its pinned ZIP before compiling."""

import hashlib
import json
import os
import sys
import tarfile
import zipfile
from pathlib import Path


def source_evidence(goroot, module):
    archive = goroot / "lib/fips140/v1.0.1.zip"
    base = module.parent.parent
    if module != base / "fips140/v1.0.1" or base.name != "fips140@v1.0.1":
        raise ValueError("Unexpected Go module path")
    files = set()
    with zipfile.ZipFile(archive) as frozen:
        for name in frozen.namelist():
            relative = Path(name).relative_to("golang.org/fips140@v1.0.1")
            path = base / relative
            if path.is_symlink() or path.read_bytes() != frozen.read(name):
                raise ValueError("The Go-selected module differs from the frozen archive")
            files.add(relative)
    if {p.relative_to(base) for p in base.rglob("*") if p.is_file() or p.is_symlink()} != files:
        raise ValueError("Additional files in the selected module")
    report = dict(matchedModuleFiles=len(files), toolchainSourceChecked=False)
    if os.environ.get("QRED_GEOMYS_SOURCE"):
        source = Path(os.environ["QRED_GEOMYS_SOURCE"])
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if digest != "91bc8b908d3006653db75ed54906ce541ea390515c61040010f015d116547f19":
            raise ValueError("Review the toolchain archive digest")
        count = 0
        with tarfile.open(source) as archive:
            revision = archive.pax_headers.get("comment")
            if revision != "6e72b6add272ab1062a39d73026dd81ab87e2c94":
                raise ValueError("Unexpected toolchain source revision")
            for member in archive:
                if member.isfile():
                    path = goroot / member.name.split("/", 1)[1]
                    if path.is_symlink() or path.read_bytes() != archive.extractfile(member).read():
                        raise ValueError("Toolchain source differs from the reviewed archive")
                    count += 1
        report.update(toolchainSourceChecked=True, toolchainRevision=revision, toolchainArchive=digest,
                      matchedToolchainFiles=count)
    return report


if __name__ == "__main__":
    print(json.dumps(source_evidence(Path(sys.argv[1]), Path(sys.argv[2]))))

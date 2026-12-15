"""Package one clean revision, reproducible verifier, public examples and passing test runs."""

import hashlib
import html
import json
import re
import subprocess
import zipfile
from pathlib import Path

from check import DIR, GENERATED, HTML, OUT, PDF, ROOT, SAMPLES, SITE, check_samples, sha


def read(path):
    return json.loads(path.read_text())


def review(build, reports):
    rows = []
    for path, report in reports:
        network = "Local files only"
        if report["offlineEmulation"]:
            network += " + offline emulation"
        label = html.escape(report["engine"] + " " + report["version"])
        host = html.escape(report["os"] + " " + report["arch"])
        rows.append(f'<tr><td><a href="{path.name}">{label}</a></td><td>{host}</td>'
                    f'<td>{network}</td><td>Passed</td></tr>')
    first = reports[0][1]
    hashes = build["hashes"]
    data = dict(COMMIT=build["commit"], HTML=hashes["html"], WASM=hashes["wasm"], ARCHIVE=hashes["archive"],
                COUNT=len(reports), CASES=len(first["cases"]), FAULTS=len(first["blockedFaults"]),
                MODULEFILES=build["provenance"]["matchedModuleFiles"],
                TOOLFILES=build["provenance"]["matchedToolchainFiles"],
                DATE=max(report["finishedUTC"] for _, report in reports)[:10])
    text = (DIR / "review.html").read_text().replace("@@RUNS@@", "".join(rows))
    for key, value in data.items():
        text = text.replace("@@" + key + "@@", html.escape(str(value)))
    assert "@@" not in text
    return text.encode()


def validate(path, report, build):
    assert re.fullmatch(r"run-(chromium|firefox|webkit)-[0-9.]+\.json", path.name)
    assert path.name == f'run-{report["engine"]}-{report["version"]}.json'
    assert report["build"] == build["commit"] and report["htmlSHA256"] == build["hashes"]["html"]
    assert report["fixtureIndexSHA256"] == sha(OUT / "fixtures.json")
    assert report["observedNetworkRequests"] == 0 and report["fileOnlyRouting"] and report["staleResultCleared"]
    assert report["offlineEmulation"] or report["engine"] == "webkit"
    startup = report["startup"]
    assert startup["wasmSHA256"] == build["hashes"]["wasm"] and startup["approvedServices"] == ["digest", "verify", "verify"]
    assert startup["enforced"] and startup["enabled"] and startup["changedMessageRejected"]
    assert startup["sha256ABC"] == startup["rfc8032Test1"] == "pass" and startup["validatedDeployment"] is False
    assert set(report["blockedFaults"]) == {"verify indicator after startup", "pin", "binary", "indicator",
                                           "mode", "version", "positive", "sign", "generate", "derive", "enroll", "protect", "approve"}
    cases = report["cases"]
    expected = {"real PDF receipt": "verified", "real printed seal transport": "verified",
                "fictional record": "verified", "reversed multipart": "verified", "shuffled bundle": "verified",
                "partial document": "partial", "detached signature": "verified", "digest match": "matched",
                "digest only": "computed"}
    assert len(cases) == 26
    assert all(cases[name]["verdict"] == verdict for name, verdict in expected.items())
    assert all(case["verdict"] == expected.get(name, "failed") for name, case in cases.items())
    assert {"year 2027 to 2022", "changed PDF byte", "signed inconsistent root", "digest mismatch"} <= set(cases)


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    destination = OUT / "QRed-Level1-Evidence.zip"
    destination.unlink(missing_ok=True)
    build = read(OUT / "build.json")
    assert not build["dirty"] and build["provenance"]["toolchainSourceChecked"]
    assert build["commit"] == subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    assert not subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT)
    assert sha(HTML) == build["hashes"]["html"]
    check_samples(build)
    origin = read(SITE / "evidence.json")
    assert not origin["build"]["dirty"] and origin["build"]["commit"] == build["commit"]
    assert origin["examples"] == {name: sha(SAMPLES / name) for name in PDF}
    reports = [(p, read(p)) for p in sorted(OUT.glob("run-*.json"))]
    assert reports and any(r["offlineEmulation"] for _, r in reports)
    for path, report in reports:
        validate(path, report, build)
        assert report["cases"] == reports[0][1]["cases"]
    subprocess.run(["node", "frontend/scripts/level1/build.mjs", "--offline"], cwd=ROOT, check=True)
    assert build == read(OUT / "build.json") and sha(HTML) == build["hashes"]["html"], "Rebuild differs"
    files = {HTML.name: HTML.read_bytes(), "build.json": (OUT / "build.json").read_bytes(),
             "fixtures.json": (OUT / "fixtures.json").read_bytes(), "fixture-origin.json": (SITE / "evidence.json").read_bytes(),
             "Start-here.html": review(build, reports)}
    for path, _ in reports:
        files[path.name] = path.read_bytes()
    for name in sorted(PDF | GENERATED):
        files["examples/" + name] = (SAMPLES / name).read_bytes()
    files["SHA256SUMS.txt"] = "".join(hashlib.sha256(files[name]).hexdigest() + "  " + name + "\n"
                                       for name in sorted(files)).encode()
    with zipfile.ZipFile(destination, "w") as archive:
        for name, contents in files.items():
            archive.writestr(zipfile.ZipInfo(name), contents, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(destination) as archive:
        assert archive.testzip() is None and all(archive.read(name) == data for name, data in files.items())
    print(sha(destination), destination.name)


if __name__ == "__main__":
    main()

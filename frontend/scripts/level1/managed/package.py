"""Collect a tested, public evaluation kit. Never read operator directories or signing backups."""

import hashlib
import json
import subprocess
import zipfile
from datetime import datetime, timezone
from pathlib import Path

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
ART = ROOT / "test-artifacts"
LAB = ART / "level1-managed-test"
OFFLINE = ART / "level1-offline"
AUTH = ART / "level1-authority"
ENV = ART / "level1-environment"
PREP = ART / "level1-prepare"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def main():
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    destination = ART / "QRed-Release-Kit.zip"
    destination.unlink(missing_ok=True)
    assert not subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT)
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip()
    lab, signer, preparer, worksheet = [read(folder / "evidence.json") for folder in (LAB, AUTH, PREP, ENV)]
    install = read(OFFLINE / "install-evidence.json")
    for report in (lab, signer, preparer, worksheet, install):
        assert report["observedNetworkAttempts"] == 0
    build = lab["build"]
    profile = build["application"]["profile"]
    assert build == read(LAB / "build.json") and signer["build"] == read(AUTH / "build.json")
    for record in (build, signer["build"], read(OFFLINE / "build.json")):
        assert record["commit"] == commit and not record["dirty"] and not record["validatedDeployment"]
        assert record["provenance"]["toolchainSourceChecked"]
    assert lab["syntheticApproval"] and profile["basis"] == "lab" and lab["privateOperationsInVerifier"] == 0
    assert lab["startup"] == read(LAB / "QRed-startup.json") and lab["pdfOperations"]["verify"] >= 2
    assert signer["disposableAuthority"] and signer["encryptedBackupReopened"] and signer["pdfVerified"]
    assert not signer["privateKeyExportedInClear"] and signer["separateProfiles"] and signer["importedTestVector"]
    assert install["commit"] == preparer["commit"] == commit and install["savedLauncherIdentical"]
    assert install["launcherSHA256"] == preparer["matchedLauncherSHA256"] == build["hashes"]["html"]
    assert preparer["newSequenceBound"] and preparer["repeatable"]
    review = worksheet["labReport"]
    assert review["status"] == "lab-only" and not review["deploymentAuthorized"] and all(review["checks"].values())
    assert review["records"]["statementSHA256"] == install["statementSHA256"]
    record = read(LAB / "record.json")
    assert record["statementHash"] == install["statementSHA256"] and record["minimum"] == profile["sequence"]
    assert record["keyId"] == lab["startup"]["release"]["releaseKeySHA256"]
    files = {}
    for directory, folder, names in [
        ("Sample", LAB, ["QRed-Review.html", "QRed-Release.txt", "QRed-Distribution.txt", "QRed-startup.json",
                         "lab.sig", "distribution.sig", "record.json", "evidence.json"]),
        ("Base", LAB, ["QRed-PDF.qred", "QRed-Template.txt", "build.json"]),
        ("Authority", AUTH, ["QRed-Authority.html", "build.json", "evidence.json"]),
        ("Prepare", PREP, ["QRed-Prepare.html", "evidence.json"]),
        ("Install", OFFLINE, ["QRed-Install.html", "install-evidence.json"]),
        ("Environment", ENV, ["QRed-Environment.html", "evidence.json"]),
    ]:
        for name in names:
            files[directory + "/" + name] = (folder / name).read_bytes()
    for path, expected in {
        "Sample/QRed-Review.html": install["launcherSHA256"],
        "Sample/QRed-Release.txt": review["records"]["approvalSHA256"],
        "Sample/QRed-Distribution.txt": install["statementSHA256"],
        "Sample/QRed-startup.json": review["records"]["startupSHA256"],
        "Sample/distribution.sig": install["distributionSHA256"],
        "Sample/lab.sig": json.loads(files["Sample/QRed-Distribution.txt"].splitlines()[1])["signatureHash"],
        "Base/QRed-Template.txt": build["hashes"]["template"],
        "Base/QRed-PDF.qred": build["application"]["hash"],
        "Authority/QRed-Authority.html": signer["build"]["hashes"]["html"],
        "Install/QRed-Install.html": install["checkerSHA256"],
        "Prepare/QRed-Prepare.html": preparer["toolSHA256"],
        "Environment/QRed-Environment.html": worksheet["worksheetSHA256"],
    }.items():
        assert sha(files[path]) == expected, path
    assert len(files["Sample/distribution.sig"]) == 64
    for name in ("example.pdf", "public-key.txt", "page-seal.txt"):
        data = (ART / "browser-level1/examples" / name).read_bytes()
        assert sha(data) == read(ART / "browser-level1/evidence.json")["examples"][name]
        files["Examples/" + name] = data
    assert sha(files["Examples/example.pdf"]) == lab["example"]
    deadline = datetime.fromtimestamp(profile["expires"] / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    guide = (DIR / "guide.html").read_text().replace("@@COMMIT@@", commit).replace("@@UNTIL@@", deadline)
    files["Start-here.html"] = guide.encode()
    files["SHA256SUMS.txt"] = "".join(sha(data) + "  " + name + "\n" for name, data in sorted(files.items())).encode()
    with zipfile.ZipFile(destination, "w") as archive:
        for name, data in files.items():
            archive.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(destination) as archive:
        assert archive.testzip() is None and all(archive.read(name) == data for name, data in files.items())
    print(sha(destination.read_bytes()), destination.name)


if __name__ == "__main__":
    main()

"""Run two independently signed fictional releases in an offline Chromium profile."""

import base64
import hashlib
import json
import os
import platform
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
OUT = ROOT / "test-artifacts/level1-managed-test"
SITE = ROOT / "test-artifacts/browser-level1"
EXAMPLE = SITE / "examples/example.pdf"
KEY = SITE / "examples/public-key.txt"
PROGRAM = OUT / "QRed-PDF.qred"
HTML = OUT / "QRed-Review.html"
REPORT = OUT / "evidence.json"
OBSERVER = (DIR.parent / "observer.js").read_text() + """
window.violations = 0;
document.addEventListener("securitypolicyviolation", () => window.violations++);
SubtleCrypto.prototype.verify = () => { throw new Error("Unexpected verifier"); };
const pixels = CanvasRenderingContext2D.prototype.getImageData;
window.blanked = 0;
CanvasRenderingContext2D.prototype.getImageData = function(...args) {
    const image = pixels.apply(this, args);
    if (window.hidePage) { image.data.fill(255); window.blanked++; }
    return image;
};
"""


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_releases(browser, temp):
    signer = browser.new_page(offline=True)
    stub = temp / "test.html"
    stub.write_text("<!doctype html><title>Fictional release test</title>")
    signer.goto(stub.as_uri())
    public = signer.evaluate("""async () => {
        const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
        window.approve = async data => Array.from(new Uint8Array(await crypto.subtle.sign(
            "Ed25519", pair.privateKey, new TextEncoder().encode(data))));
        return Array.from(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    }""")
    now = int(time.time() * 1000)
    profile = dict(basis="lab", browser="Chrome", major=int(browser.version.split(".")[0]),
                   system={"Darwin": "macOS"}.get(platform.system(), platform.system()),
                   systemVersion="test", hardware="test", review="Synthetic browser evaluation",
                   releaseKey=base64.urlsafe_b64encode(bytes(public)).decode().rstrip("="),
                   issued=now - 5000, expires=now + 86400000)
    manifest = temp / "profile.json"
    previous = temp / "prior.html"
    signatures = []
    for sequence in (1, 2):
        profile["sequence"] = sequence
        manifest.write_text(json.dumps(profile))
        subprocess.run(["node", DIR.parent / "build.mjs", "--managed"], cwd=ROOT, check=True,
                       env={**os.environ, "QRED_REVIEW_PROFILE": str(manifest), "QRED_REVIEW_TEST": "1"},
                       stdout=subprocess.DEVNULL)
        build = json.loads((OUT / "build.json").read_text())
        request = (OUT / "QRed-Release.txt").read_bytes().decode()
        domain, body, end = request.split("\n")
        assert domain == "QRed public verification review v1" and end == ""
        assert json.loads(body) == dict(scope="evaluation-only", module="5247-v1.0.1", profile=profile,
                                        commit=build["commit"], hash=sha(PROGRAM), wasm=build["hashes"]["wasm"])
        assert build["hashes"]["html"] == sha(HTML) and build["application"]["hash"] == sha(PROGRAM)
        signatures.append(bytes(signer.evaluate("data => window.approve(data)", request)))
        if sequence == 1:
            previous.write_bytes(HTML.read_bytes())
            first = sha(PROGRAM)
        else:
            assert first == sha(PROGRAM)
    # Form the signed distribution independently of the JavaScript parser.
    key_id = hashlib.sha256(bytes(public)).hexdigest()
    payload = dict(scope="evaluation-only", keyId=key_id, sequence=profile["sequence"], expires=profile["expires"],
                   approvalHash=sha(OUT / "QRed-Release.txt"), signatureHash=hashlib.sha256(signatures[1]).hexdigest(),
                   launcherHash=sha(HTML), programHash=sha(PROGRAM))
    statement = "QRed distribution review v1\n" + json.dumps(payload, separators=(",", ":")) + "\n"
    (OUT / "QRed-Distribution.txt").write_bytes(statement.encode())
    distribution = signer.evaluate("data => window.approve(data)", statement)
    (OUT / "distribution.sig").write_bytes(bytes(distribution))
    record = dict(keyId=key_id, minimum=profile["sequence"], statementHash=hashlib.sha256(statement.encode()).hexdigest())
    (OUT / "record.json").write_text(json.dumps(record) + "\n")
    signer.close()
    (OUT / "lab.sig").write_bytes(signatures[1])
    return build, previous, signatures


def navigate(context, path=HTML, script=""):
    page = context.new_page()
    page.add_init_script(OBSERVER + script)
    page.goto(path.as_uri())
    return page


def stopped(page):
    expect(page.locator("#status")).to_have_attribute("data-state", "stopped", timeout=60000)
    expect(page.locator("#check")).to_be_disabled()
    expect(page.locator("#save")).to_be_disabled()
    expect(page.locator("#result")).to_be_hidden()


def close(page):
    assert page.evaluate("violations === 0 && counts.generate + counts.derive + counts.sign === 0")
    page.close()


def load(page, signature, program=PROGRAM, valid=True):
    expect(page.locator("#program")).to_be_enabled(timeout=30000)
    expect(page.locator("#authority")).to_have_text(hashlib.sha256(base64.urlsafe_b64decode(
        json.loads((OUT / "QRed-Release.txt").read_text().splitlines()[1])["profile"]["releaseKey"] + "=")).hexdigest())
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_input_files("#program", program)
    expect(page.locator("#open")).to_be_disabled()
    page.set_input_files("#approvalSig", dict(name="lab.sig", mimeType="application/octet-stream", buffer=signature))
    page.click("#open")
    if not valid:
        stopped(page)
        close(page)
        return
    expect(page.locator("#status")).to_have_attribute("data-state", "ready", timeout=30000)
    assert page.evaluate("counts.verify === 3 && counts.digest === 4")
    assert page.locator("#mode").input_value() == "pdf"


def pdf(page, state, key=KEY, file=EXAMPLE):
    page.set_input_files("#key", key)
    page.set_input_files("#file", file)
    expect(page.locator("#result")).to_be_hidden()
    page.click("#check")
    if state == "stopped":
        stopped(page)
    else:
        expect(page.locator("#result")).to_have_attribute("data-state", state, timeout=135000)


def exercise(browser, temp, build, old, signatures):
    site = json.loads((SITE / "evidence.json").read_text())
    for name in ("commit", "dirty"):
        assert site["build"][name] == build[name], "Rebuild the browser examples from this revision"
    for path in (EXAMPLE, KEY):
        assert sha(path) == site["examples"][path.name]
    context = browser.new_context(offline=True, viewport={"width": 390, "height": 844})
    denied, errors = [], []
    context.on("request", lambda r: denied.append(r.method) if not r.url.startswith(("file:", "blob:", "data:")) else None)
    context.on("weberror", lambda err: errors.append(type(err.error).__name__))
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(("file:", "blob:", "data:"))
                  else route.abort())
    older, approval = signatures
    for script in ["Date.now = () => 1;", "Date.now = () => 8640000000000000;",
                   "Object.defineProperty(navigator, 'userAgent', {value:'Unsupported'});"]:
        page = navigate(context, script=script)
        stopped(page)
        close(page)
    denied_storage = navigate(context, script="IDBFactory.prototype.open = () => { throw new Error(); };")
    load(denied_storage, approval, valid=False)
    changed = temp / "altered.qred"
    changed.write_bytes(PROGRAM.read_bytes()[:-1] + b"!")
    load(navigate(context), approval, changed, valid=False)
    load(navigate(context), older, valid=False)
    # Failed installations must not advance the release number. A real older
    # approval can still be installed before the valid successor arrives.
    prior = navigate(context, old)
    load(prior, older)
    page = navigate(context)
    load(page, approval)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    prior.click("#check")
    stopped(prior)
    close(prior)
    load(navigate(context, old), older, valid=False)
    before = page.evaluate("counts")
    pdf(page, "verified")
    after = page.evaluate("counts")
    delta = {name: count - before[name] for name, count in after.items()}
    assert delta["verify"] >= 2 and delta["digest"] >= 4
    expect(page.locator("#title")).to_have_text("PDF and page signatures verified")
    page.locator("details").first.locator("summary").click()
    with page.expect_download() as download:
        page.click("#save")
    report = json.loads(download.value.path().read_text())
    assert report["validatedDeployment"] is False
    (OUT / "QRed-startup.json").write_text(json.dumps(report) + "\n")
    assert report["release"]["approvalSHA256"] == sha(OUT / "QRed-Release.txt")
    assert report["release"]["hardwareAttestedByBrowser"] is False
    assert report["release"]["release"] == 2 and report["release"]["releaseSHA256"] == sha(PROGRAM)
    assert "example.pdf" not in json.dumps(report) and KEY.read_text().strip() not in json.dumps(report)
    wrong = temp / "wrong.txt"
    wrong.write_text(build["application"]["profile"]["releaseKey"])
    pdf(page, "failed", key=wrong)
    mutated = temp / "altered.pdf"
    data = bytearray(EXAMPLE.read_bytes())
    data[7] ^= 1
    mutated.write_bytes(data)
    pdf(page, "failed", file=mutated)
    # Keep the receipt and every byte valid. A receipt-only shortcut would
    # pass here even though no page pixels are available to the QR reader.
    page.evaluate("window.hidePage = true")
    pdf(page, "failed")
    assert page.evaluate("blanked > 0")
    page.click("#clear")
    expect(page.locator("#result")).to_be_hidden()
    page.evaluate("window.hidePage = false; window.fault = 'verify-indicator'")
    pdf(page, "stopped")
    assert page.evaluate("faults > 0")
    close(page)
    page = navigate(context)
    load(page, approval)
    page.evaluate("Date.now = () => 8640000000000000")
    page.click("#check")
    stopped(page)
    close(page)
    context.close()
    assert not denied and not errors, (denied, errors)
    return dict(build=build, browser=browser.version, os=platform.system(), architecture=platform.machine(),
                offline=True, observedNetworkAttempts=len(denied), example=sha(EXAMPLE), pdfOperations=delta,
                startup=report, syntheticApproval=True, privateOperationsInVerifier=0,
                rejected=["not yet effective", "expired", "browser mismatch", "storage failure",
                          "altered component", "different approval", "superseded tab", "rollback",
                          "wrong key", "changed PDF", "unreadable seals", "missing indicator", "expired session"])


def main():
    if not __debug__:
        raise RuntimeError("Run with Python assertions enabled")
    REPORT.unlink(missing_ok=True)
    with sync_playwright() as api, TemporaryDirectory() as folder:
        browser = api.chromium.launch()
        temp = Path(folder)
        data = exercise(browser, temp, *build_releases(browser, temp))
        browser.close()
        REPORT.write_text(json.dumps(data, indent=2) + "\n")
        print(f"Offline managed review passed. Evidence in {REPORT}")


if __name__ == "__main__":
    main()

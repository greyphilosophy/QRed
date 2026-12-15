"""Run the delivered file in a fresh browser context. Use fictional inputs only."""

import argparse
import base64
import hashlib
import json
import platform
import subprocess
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
OUT = ROOT / "test-artifacts/level1-offline"
SITE = ROOT / "test-artifacts/browser-level1"
HTML = OUT / "QRed-Offline-Verifier.html"
SAMPLES = OUT / "examples"
OBSERVER = (DIR.parent / "observer.js").read_text() + """
window.bootHashes = 0;
const hash = SubtleCrypto.prototype.digest;
SubtleCrypto.prototype.digest = async function(...args) {
    if (++window.bootHashes !== 1) throw new Error("Unexpected Web Crypto hash");
    const digest = await hash.apply(this, args);
    if (window.fault === "pin") { new Uint8Array(digest)[0] ^= 1; window.faults++; }
    return digest;
};
SubtleCrypto.prototype.verify = () => { throw new Error("Unexpected Web Crypto verification"); };
window.cspErrors = 0;
document.addEventListener("securitypolicyviolation", () => window.cspErrors++);
"""
GENERATED = {"test-public.txt", "abc.txt", "signature.txt", "year.txt", "changed-year.txt", "multipart.txt",
             "changed-part.txt", "page-two.txt", "bundle.txt", "wrong-root.txt"}
PDF = {"example.pdf", "public-key.txt", "page-seal.txt"}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, obj):
    path.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")


def fixtures(context, build):
    site = json.loads((SITE / "evidence.json").read_text())
    assert site["build"]["commit"] == build["commit"] and site["build"]["dirty"] == build["dirty"]
    assert set(site["examples"]) == PDF
    for report in OUT.glob("run-*.json"):
        report.unlink()
    SAMPLES.mkdir(exist_ok=True)
    for name in PDF:
        source = SITE / "examples" / name
        assert sha(source) == site["examples"][name]
        (SAMPLES / name).write_bytes(source.read_bytes())
    page = context.new_page()
    page.goto((OUT / "examples.html").as_uri())
    examples = page.evaluate("window.examples")
    page.close()
    assert set(examples) == GENERATED
    for name, value in examples.items():
        (SAMPLES / name).write_text(value, encoding="utf-8")
    save(OUT / "fixtures.json", dict(html=sha(HTML), source=build["commit"],
                                    samples={name: sha(SAMPLES / name) for name in GENERATED | PDF}))


def check_samples(build):
    data = json.loads((OUT / "fixtures.json").read_text())
    assert data["html"] == sha(HTML) and data["source"] == build["commit"]
    assert set(data["samples"]) == GENERATED | PDF
    assert all(sha(SAMPLES / name) == digest for name, digest in data["samples"].items())


def start(context, fault=""):
    page = context.new_page()
    page.add_init_script(OBSERVER + "\nwindow.fault=" + json.dumps(fault))
    page.goto(HTML.as_uri())
    expect(page.locator("#status")).to_have_attribute("data-state", "stopped" if fault else "ready", timeout=40000)
    assert page.evaluate("bootHashes === 1 && cspErrors === 0")
    return page


def run_controls(context, build, engine):
    page = start(context)
    assert page.evaluate("counts.digest === 1 && counts.verify === 2 && responses === 3")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    checks = {}

    def exercise(label, mode, source, state, text, key="test-public.txt", field="", minimum=(0, 0)):
        page.select_option("#mode", mode)
        if mode != "digest":
            page.set_input_files("#key", SAMPLES / key if isinstance(key, str) else key)
        page.set_input_files("#file", SAMPLES / source if isinstance(source, str) else source)
        if mode == "detached":
            page.fill("#signature", (SAMPLES / "signature.txt").read_text())
        if mode == "digest":
            page.fill("#expected", field)
        result = page.locator("#result")
        expect(result).to_be_hidden()
        before = page.evaluate("counts")
        page.click("#check")
        expect(result).to_have_attribute("data-state", state, timeout=40000)
        expect(result).to_contain_text(text)
        after = page.evaluate("counts")
        delta = {op: after[op] - before[op] for op in ("digest", "verify")}
        assert delta["digest"] >= minimum[0] and delta["verify"] >= minimum[1], label
        if state in ("partial", "verified"):
            assert isinstance(key, str)
            raw = base64.urlsafe_b64decode((SAMPLES / key).read_text().strip() + "==")
            expect(page.locator("#hash")).to_have_text(hashlib.sha256(raw).hexdigest())
        checks[label] = dict(verdict=state, approved=delta)
        print(engine, label, state, flush=True)

    def blob(content, name="test.txt"):
        return dict(name=name, mimeType="application/octet-stream", buffer=content)

    exercise("real PDF receipt", "receipt", "example.pdf", "verified", "PDF receipt signature", "public-key.txt", minimum=(2, 1))
    changed = bytearray((SAMPLES / "example.pdf").read_bytes())
    changed[7] = ord("6") if changed[7] != ord("6") else ord("7")
    exercise("changed PDF byte", "receipt", blob(bytes(changed)), "failed", "Signature verification failed", "public-key.txt", minimum=(2, 1))
    exercise("wrong key", "receipt", "example.pdf", "failed", "does not match")
    exercise("missing key", "receipt", "example.pdf", "failed", "public key", [])
    exercise("real printed seal transport", "records", "page-seal.txt", "verified", "Seal signature verified", "public-key.txt", minimum=(1, 1))
    exercise("fictional record", "records", "year.txt", "verified", "Seal signature verified", minimum=(1, 1))
    exercise("year 2027 to 2022", "records", "changed-year.txt", "failed", "Signature verification failed", minimum=(1, 1))
    exercise("shuffled bundle", "records", "bundle.txt", "verified", "3 signed records", minimum=(8, 3))
    exercise("signed inconsistent root", "records", "wrong-root.txt", "failed", "ordered page hashes", minimum=(8, 3))
    exercise("partial document", "records", "page-two.txt", "partial", "Page 2 of 3", minimum=(1, 1))
    exercise("reversed multipart", "records", "multipart.txt", "verified", "Seal signature verified", minimum=(2, 1))
    exercise("damaged fragment", "records", "changed-part.txt", "failed", "digest does not match", minimum=(2, 0))
    first = (SAMPLES / "multipart.txt").read_bytes().splitlines()[0]
    exercise("incomplete", "records", blob(first), "failed", "every fragment")
    exercise("duplicate", "records", blob(first + b"\n" + first), "failed", "duplicate")
    for v in (4, 6, 7):
        exercise("unsupported v" + str(v), "records", blob(f"QRED{v}:AA".encode()), "failed", "Use QRed v3")
    exercise("detached signature", "detached", "abc.txt", "verified", "File signature verified", minimum=(1, 1))
    exercise("changed message", "detached", blob(b"abd"), "failed", "Signature verification failed", minimum=(1, 1))
    valid_key = (SAMPLES / "test-public.txt").read_bytes()
    exercise("private filename", "detached", "abc.txt", "failed", "public key", blob(valid_key, "qred-ed25519-private-key.txt"))
    exercise("malformed key", "detached", "abc.txt", "failed", "32-byte", blob(b"bad"))
    exercise("small order key", "detached", "abc.txt", "failed", "Signature verification failed", blob(base64.b64encode(bytes(32))))
    digest = sha(SAMPLES / "abc.txt")
    exercise("digest only", "digest", "abc.txt", "computed", digest, minimum=(1, 0))
    exercise("digest mismatch", "digest", "abc.txt", "failed", "mismatch", field="0" * 64, minimum=(1, 0))
    exercise("malformed reference", "digest", "abc.txt", "failed", "64 hexadecimal", field="00")
    exercise("digest match", "digest", "abc.txt", "matched", digest, field=digest.upper(), minimum=(1, 0))
    page.fill("#expected", "000")
    expect(page.locator("#result")).to_be_hidden()
    page.locator("details").first.locator("summary").click()
    with page.expect_download(timeout=10000) as download:
        page.click("#save")
    report = json.loads(download.value.path().read_text())
    assert report["wasmSHA256"] == build["hashes"]["wasm"] and report["validatedDeployment"] is False
    assert report["approvedServices"] == ["digest", "verify", "verify"] and report["changedMessageRejected"]
    assert set(report) == {"scope", "validatedDeployment", "module", "certificateReference", "wasmSHA256",
                           "checkedAtBrowserUTC", "enabled", "enforced", "approvedServices", "sha256ABC",
                           "rfc8032Test1", "changedMessageRejected"}
    assert page.evaluate("bootHashes === 1 && cspErrors === 0 && counts.generate + counts.derive + counts.sign === 0")
    assert page.evaluate("responses === counts.verify + counts.digest")
    page.select_option("#mode", "detached")
    page.set_input_files("#key", SAMPLES / "test-public.txt")
    page.set_input_files("#file", SAMPLES / "abc.txt")
    page.fill("#signature", (SAMPLES / "signature.txt").read_text())
    page.evaluate("window.fault = 'verify-indicator'")
    page.click("#check")
    expect(page.locator("#status")).to_have_attribute("data-state", "stopped")
    expect(page.locator("#controls")).to_have_js_property("disabled", True)
    expect(page.locator("#check")).to_be_disabled()
    expect(page.locator("#result")).to_be_hidden()
    assert page.evaluate("faults === 1 && !document.querySelector('#file').files.length")
    page.close()
    faults = ["pin", "binary", "indicator", "mode", "version", "positive", "sign", "generate", "derive", "enroll", "protect", "approve"]
    for fault in faults:
        page = start(context, fault)
        expect(page.locator("#controls")).to_have_js_property("disabled", True)
        expect(page.locator("#check")).to_be_disabled()
        expect(page.locator("#save")).to_be_disabled()
        assert page.evaluate("faults") == 1
        if fault in ("sign", "generate", "derive", "enroll", "protect", "approve", "binary"):
            assert page.evaluate("responses === 1 && lastEmpty"), fault
        page.close()
    return dict(startup=report, cases=checks, blockedFaults=["verify indicator after startup", *faults], staleResultCleared=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--fixtures", action="store_true")
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Enable assertions")
    build = json.loads((OUT / "build.json").read_text())
    assert sha(HTML) == build["hashes"]["html"]
    assert build["commit"] == subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    with sync_playwright() as pw:
        browser = getattr(pw, args.engine).launch()
        path = OUT / f"run-{args.engine}-{browser.version}.json"
        path.unlink(missing_ok=True)
        # Playwright WebKit blocks even file: navigation in offline mode.
        offline = args.engine != "webkit"
        context = browser.new_context(offline=offline, service_workers="block", viewport={"width": 360, "height": 800})
        attempts, errors = [], []
        allowed = {HTML.as_uri(), (OUT / "examples.html").as_uri()}
        def permitted(url):
            return url in allowed or url.startswith("blob:")
        def route(request):
            if permitted(request.request.url):
                request.continue_()
            else:
                attempts.append(True)
                request.abort()
        context.route("**/*", route)
        context.on("request", lambda r: None if permitted(r.url) else attempts.append(True))
        context.on("page", lambda page: page.on("pageerror", lambda e: errors.append(type(e).__name__)))
        if args.fixtures:
            fixtures(context, build)
        check_samples(build)
        results = run_controls(context, build, args.engine)
        assert not attempts and not errors, (len(attempts), errors)
        results.update(build=build["commit"], htmlSHA256=sha(HTML), fixtureIndexSHA256=sha(OUT / "fixtures.json"),
                       engine=args.engine, version=browser.version, os=platform.system(), arch=platform.machine(),
                       playwright=version("playwright"), offlineEmulation=offline, fileOnlyRouting=True,
                       observedNetworkRequests=0, finishedUTC=datetime.now(timezone.utc).isoformat())
        context.close()
        browser.close()
        save(path, results)
        print("Passed", path.name)


if __name__ == "__main__":
    main()

"""Exercise the isolated evaluation site with synthetic inputs only."""

import hashlib
import json
import platform
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "test-artifacts/browser-level1"
SITE = OUT / "site"
sys.path.insert(0, str(ROOT / "tests"))
from browser_helpers import (
    OfflineNetworkGuard, choose_layout, prepare_text_for_offline, show_file_inputs,
    show_seal_details, show_sealer, stamp_and_save, wait_for_offline_resources,
)
from deployment_helpers import DEMO_PUBLIC_KEY, make_simple_pdf


# Observe only the operation names. Inject faults after the application has
# checked the Wasm digest or after the worker has read the service indicator.
OBSERVER = r"""
window.counts = {generate: 0, derive: 0, sign: 0, verify: 0, digest: 0};
window.faults = 0;
window.Worker = class extends Worker {
    constructor(...args) {
        super(...args);
        this.addEventListener("message", ({data}) => {
            if (!Array.isArray(data?.approved) || !Object.hasOwn(counts, data.op)) return;
            if (window.fault === "indicator") {
                data.approved = [];
                window.faults++;
            }
            if (data.approved.includes(data.op)) counts[data.op]++;
        }, true);
    }
    postMessage(data, ...args) {
        if (window.fault === "binary" && data?.source instanceof ArrayBuffer && data.request) {
            data.source = data.source.slice(0);
            // Damage only the expected integrity digest of this disposable
            // in-memory copy. A parse error would never exercise Go startup.
            const bytes = new Uint8Array(data.source);
            const marker = Uint8Array.of(255, ...new TextEncoder().encode(" Go fipsinfo "), 255, 0);
            const offset = bytes.findIndex((n, i) => n === 255 && marker.every((b, j) => bytes[i + j] === b));
            if (offset < 0) throw new Error("Missing integrity record");
            bytes[offset + marker.length] ^= 1;
            if (!WebAssembly.validate(bytes)) throw new Error("Invalid Wasm control");
            window.faults++;
        }
        return super.postMessage(data, ...args);
    }
};
"""


def start(browser, url):
    context = browser.new_context()
    guard = OfflineNetworkGuard(context, url, build=SITE)
    guard.public_paths.discard("/api/keys/default")
    page = context.new_page()
    page.add_init_script(OBSERVER)
    page.goto(url, wait_until="networkidle")
    expect(page.get_by_text("Evaluation only.", exact=False)).to_be_visible()
    show_sealer(page)
    expect(page.locator('optgroup[label="Post-quantum"]')).to_be_disabled()
    return page, guard


def reject_fault(browser, url, fault):
    page, guard = start(browser, url)
    guard.block()
    page.evaluate("value => window.fault = value", fault)
    for _ in range(2):
        page.get_by_role("button", name="Generate key pair", exact=True).click()
        expect(page.locator("#signing-key-status")).to_contain_text("Local cryptography unavailable")
        expect(page.get_by_label("Private Key", exact=True)).to_have_value("")
        page.evaluate("window.fault = null")
    assert page.evaluate("window.faults") == 1
    assert page.evaluate("counts.generate") == 0
    guard.assert_quiet()
    page.context.close()


def offline(browser, url, tmp):
    source = tmp / "fictional.pdf"
    make_simple_pdf(str(source))
    page, guard = start(browser, url)
    prepare_text_for_offline(page)
    wait_for_offline_resources(page, pdf=True)
    show_sealer(page)
    guard.block()
    page.get_by_role("button", name="Generate key pair", exact=True).click()
    status = page.locator("#signing-key-status")
    expect(status).to_contain_text("Key pair generated.")
    for kind in ("private", "public"):
        with page.expect_download() as download:
            page.get_by_role("button", name=f"Save {kind} key", exact=True).click()
        download.value.save_as(tmp / f"{kind}.txt")
    finish = page.get_by_role("button", name="Finish & clear", exact=True)
    finish.click()
    show_sealer(page)
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_label("Open private key file", exact=True).set_input_files(tmp / "private.txt")
    expect(status).to_contain_text("Private key opened.")
    page.get_by_label("Open PDF", exact=True).set_input_files(source)
    choose_layout(page, "legal-footer")
    sealed, result = stamp_and_save(page, source, tmp / "sealed.pdf")
    assert result["version"] == "3"
    counts = page.evaluate("counts")
    assert counts["generate"] == 1 and counts["derive"] >= 1
    assert counts["sign"] >= 2 and counts["digest"] > 0, counts
    finish.click()
    show_file_inputs(page)
    show_seal_details(page)
    issuer = page.get_by_label("Open issuer public key file", exact=True)
    issuer.set_input_files(tmp / "public.txt")
    pdf = page.get_by_label("Open PDF to verify", exact=True)
    proof = page.get_by_role("region", name="PDF file verification", exact=True)
    pdf.set_input_files(sealed)
    expect(proof).to_have_attribute("data-status", "matched", timeout=60000)
    checked = page.evaluate("counts")
    assert checked["verify"] > counts["verify"] and checked["digest"] > counts["digest"], checked
    issuer.set_input_files({"name": "other.txt", "mimeType": "text/plain", "buffer": DEMO_PUBLIC_KEY.encode()})
    expect(proof).to_have_attribute("data-status", "untrusted", timeout=60000)
    issuer.set_input_files(tmp / "public.txt")
    expect(proof).to_have_attribute("data-status", "matched", timeout=60000)
    changed = bytearray(sealed.read_bytes())
    changed[7] = ord("6") if changed[7] != ord("6") else ord("7")
    pdf.set_input_files({"name": "changed.pdf", "mimeType": "application/pdf", "buffer": bytes(changed)})
    expect(proof).to_have_attribute("data-status", "invalid", timeout=60000)
    guard.assert_quiet()
    page.context.close()
    return checked


def main():
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    report = OUT / "evidence.json"
    report.unlink(missing_ok=True)
    build = json.loads((OUT / "build.json").read_text())
    manifest = hashlib.sha256()
    for path in sorted((p for p in SITE.rglob("*") if p.is_file()), key=lambda p: p.as_posix()):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        manifest.update(f"{digest}  {path.relative_to(SITE).as_posix()}\n".encode())
    assert build["hashes"]["site"] == manifest.hexdigest(), "Rebuild the evaluation before testing"
    handler = partial(SimpleHTTPRequestHandler, directory=str(SITE))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        url = f"http://127.0.0.1:{server.server_port}"
        Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch()
        try:
            for fault in ("indicator", "binary"):
                reject_fault(browser, url, fault)
            with TemporaryDirectory() as tmp:
                counts = offline(browser, url, Path(tmp))
            data = dict(build=build, browser=browser.version, os=platform.system(), architecture=platform.machine(),
                        offline=True, observedNetworkAttempts=0, operationsThroughFirstMatch=counts,
                        rejected=["missing indicator", "corrupt binary", "wrong key", "altered PDF"])
            report.write_text(json.dumps(data, indent=2) + "\n")
            print(f"Offline evaluation passed. Evidence in {report}")
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()

"""Exercise the isolated site or the production app (--app) with synthetic inputs only."""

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
LOCKED = sys.argv[1:] == ["--app", "--locked"]
APP = LOCKED or sys.argv[1:] == ["--app"]
SITE = ROOT / "frontend/build" if APP else OUT / "site"
sys.path.insert(0, str(ROOT / "tests"))
from browser_helpers import (
    OfflineNetworkGuard, choose_layout, prepare_text_for_offline, show_file_inputs,
    show_seal_details, show_sealer, stamp_and_save, wait_for_offline_resources,
)
from deployment_helpers import DEMO_PUBLIC_KEY, make_simple_pdf


# Observe only the operation names. Inject faults after the application has
# checked the Wasm digest or after the worker has read the service indicator.
OBSERVER = Path(__file__).with_name("observer.js").read_text()


def start(browser, url):
    context = browser.new_context()
    guard = OfflineNetworkGuard(context, url, build=SITE)
    guard.public_paths.discard("/api/keys/default")
    page = context.new_page()
    page.add_init_script(OBSERVER)
    if APP:
        entry = url + "/?crypto=restricted"

        def navigate(route):
            assert route.request.method == "GET" and route.request.post_data is None
            if guard.preparing:
                assert route.request.is_navigation_request()
                route.continue_()
            else:
                assert route.request.service_worker
                route.abort("internetdisconnected")

        context.route(entry, navigate)
        page.goto(entry, wait_until="networkidle")
        expect(page.get_by_role("button", name="Module details")).to_be_visible()
        provisioned = json.loads((ROOT / "frontend/src/restricted/registry-signature.json").read_text())["signature"]
        if not provisioned:
            assert page.evaluate("counts.digest === 1 && counts.verify === 2")
        else:
            assert page.evaluate("counts.digest === 2 && counts.verify === 3")
        assert not page.evaluate("performance.getEntriesByType('resource').some(r => r.name.includes('/registry/') || r.name.includes('/api/auth/'))")
        mark = page.get_by_role("button", name="QRed home").locator("img")
        expect(page.locator('link[rel="icon"]')).to_have_attribute("href", mark.get_attribute("src"))
    else:
        page.goto(url, wait_until="networkidle")
        expect(page.get_by_text("Evaluation only.", exact=False)).to_be_visible()
    show_sealer(page)
    expect(page.locator('optgroup[label="Post-quantum"]')).to_be_disabled()
    return page, guard


def check_app_startup(browser, url):
    context = browser.new_context()
    page = context.new_page()
    page.goto(url, wait_until="networkidle")
    if not LOCKED:
        assert not page.evaluate("performance.getEntriesByType('resource').some(r => r.name.includes('qred-go-'))")
        page.get_by_role("button", name="About QRed").click()
        page.get_by_text("Restricted cryptography", exact=True).click()
        page.get_by_role("link", name="Start restricted session").click()
    expect(page.get_by_role("button", name="Module details")).to_be_visible()
    page.get_by_role("button", name="Module details").click()
    switch = page.get_by_role("link", name="Return to standard QRed")
    if LOCKED:
        assert not (SITE / "_worker.js").exists(), "The restricted distribution must exclude account issuance"
        expect(switch).to_have_count(0)
        page.goto(url + "/?crypto=standard")
        expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped")
    else:
        expect(switch).to_be_visible()
    context.close()

    for extension in ("js", "wasm"):
        path, = (SITE / "assets").glob(f"qred-go-*.{extension}")
        changed = bytearray(path.read_bytes())
        changed[-1] ^= 1
        context = browser.new_context()
        page = context.new_page()
        page.add_init_script(OBSERVER)
        page.route(url + "/assets/" + path.name, lambda route: route.fulfill(body=bytes(changed)))
        page.goto(url + "/?crypto=restricted")
        expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped")
        expect(page.get_by_role("button", name="Seal PDF")).to_have_count(0)
        assert page.evaluate("responses === 0")
        context.close()


def check_scanner(page):
    path, = (SITE / "assets").glob("photoScan.worker-*.js")
    for requested in (True, False):
        result = page.evaluate("""([url, restricted]) => new Promise((resolve, reject) => {
          const thread = new Worker(url, {type:"module", name:"qred-restricted"});
          const timeout = setTimeout(() => reject(new Error("No scanner response")), 10000);
          thread.onerror = () => reject(new Error("Scanner worker failed"));
          thread.onmessage = ({data}) => {
            clearTimeout(timeout);
            thread.terminate();
            resolve(data);
          };
          thread.postMessage({ live:true, restricted,
            image:{data:new Uint8ClampedArray(64 * 64 * 4), width:64, height:64} });
        })""", ["/assets/" + path.name, requested])
        if requested:
            assert result["action"]["status"] == "continue", result
        else:
            assert result.get("moduleFailed"), result


def reject_fault(browser, url, fault):
    page, guard = start(browser, url)
    guard.block()
    page.evaluate("value => window.fault = value", fault)
    for _ in range(2):
        page.get_by_role("button", name="Generate key pair", exact=True).click()
        if APP:
            expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped")
            expect(page.locator("#signing-key-status")).to_have_count(0)
            break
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
    wait_for_offline_resources(page, pdf=True, photo=APP)
    guard.block()
    if APP:
        page.reload(wait_until="networkidle")
        expect(page.get_by_role("button", name="Module details")).to_be_visible()
        check_scanner(page)
    show_sealer(page)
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
    if APP:
        page.get_by_role("button", name="Module details").click()
        page.get_by_text("Deployment evidence", exact=True).click()
        page.get_by_label("Review a user port", exact=False).check()
        with page.expect_download() as report:
            page.get_by_role("button", name="Save evidence report", exact=True).click()
        raw = report.value.path().read_text()
        evidence = json.loads(raw)
        assert not evidence["validatedDeployment"] and not evidence["deploymentAuthorized"]
        assert evidence["build"]["locked"] is LOCKED
        assert evidence["build"]["commit"] == json.loads((SITE / "build-info.json").read_text())["commit"]
        assert evidence["build"]["pins"] == json.loads((ROOT / "frontend/src/restricted/pins.json").read_text())
        assert evidence["module"]["approvedRequestsIncludingStartup"] == page.evaluate("counts")
        assert evidence["environment"]["basis"] == "user-port-review"
        assert evidence["environment"]["candidate"] is None and not evidence["environment"]["checklistComplete"]
        assert evidence["services"]["account"]["issuance"] == "blocked"
        assert evidence["services"]["mlDsa"] == "blocked"
        for forbidden in ("fictional.pdf", "changed.pdf", page.evaluate("navigator.userAgent"),
                          (tmp / "private.txt").read_text().strip(), (tmp / "public.txt").read_text().strip(), *result["seals"]):
            assert forbidden not in raw
        (tmp / "session.json").write_text(raw)
    guard.assert_quiet()
    page.context.close()
    # Export just this fictional PDF, its public key and its actual printed seal transport.
    return checked, {"example.pdf": sealed.read_bytes(), "public-key.txt": (tmp / "public.txt").read_bytes(),
                     "page-seal.txt": ("\n".join(result["seals"]) + "\n").encode()}


def main():
    if sys.argv[1:] and not APP:
        raise SystemExit("Usage: check.py [--app [--locked]]")
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    target = ROOT / "test-artifacts/level1-app" if APP else OUT
    target.mkdir(parents=True, exist_ok=True)
    report = target / "evidence.json"
    report.unlink(missing_ok=True)
    manifest = hashlib.sha256()
    for path in sorted((p for p in SITE.rglob("*") if p.is_file()), key=lambda p: p.as_posix()):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        manifest.update(f"{digest}  {path.relative_to(SITE).as_posix()}\n".encode())
    if not APP:
        build = json.loads((OUT / "build.json").read_text())
        assert build["hashes"]["site"] == manifest.hexdigest(), "Rebuild the evaluation before testing"
    handler = partial(SimpleHTTPRequestHandler, directory=str(SITE))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        url = f"http://127.0.0.1:{server.server_port}"
        Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch()
        try:
            if APP:
                check_app_startup(browser, url)
            for fault in ("indicator", "binary"):
                reject_fault(browser, url, fault)
            with TemporaryDirectory() as tmp:
                counts, examples = offline(browser, url, Path(tmp))
                if APP:
                    session = json.loads((Path(tmp) / "session.json").read_text())
            if APP:
                package = dict(session=session, siteSHA256=manifest.hexdigest(), browser=browser.version, os=platform.system(),
                               architecture=platform.machine(), offline=True, observedNetworkAttempts=0,
                               operationsThroughFirstMatch=counts,
                               rejected=["missing indicator", "corrupt binary", "wrong key", "altered PDF"])
                report.write_text(json.dumps(package, indent=2) + "\n")
                print(f"Restricted app passed in Chromium {browser.version}. Operations through first match: {counts}")
                return
            (OUT / "examples").mkdir(exist_ok=True)
            for name, contents in examples.items():
                (OUT / "examples" / name).write_bytes(contents)
            data = dict(build=build, browser=browser.version, os=platform.system(), architecture=platform.machine(),
                        offline=True, observedNetworkAttempts=0, operationsThroughFirstMatch=counts,
                        examples={name: hashlib.sha256(contents).hexdigest() for name, contents in examples.items()},
                        rejected=["missing indicator", "corrupt binary", "wrong key", "altered PDF"])
            report.write_text(json.dumps(data, indent=2) + "\n")
            print(f"Offline evaluation passed. Evidence in {report}")
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()

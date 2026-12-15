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
VERIFY_BUILD = sys.argv[1:] == ["--app", "--verify"]
APP = VERIFY_BUILD or LOCKED or sys.argv[1:] == ["--app"]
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


def start(browser, url, verify=False):
    context = browser.new_context()
    guard = OfflineNetworkGuard(context, url, build=SITE)
    guard.public_paths.discard("/api/keys/default")
    page = context.new_page()
    page.add_init_script(OBSERVER)
    if APP:
        entry = url + ("/?crypto=verify" if verify else "/?crypto=restricted")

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
        counts = page.evaluate("counts")
        assert counts["digest"] == 1 + 2 * verify + bool(provisioned)
        assert counts["verify"] == 2 + bool(provisioned)
        assert not page.evaluate("performance.getEntriesByType('resource').some(r => r.name.includes('/registry/') || r.name.includes('/api/auth/'))")
        mark = page.get_by_role("button", name="QRed home").locator("img")
        expect(page.locator('link[rel="icon"]')).to_have_attribute("href", mark.get_attribute("src"))
    else:
        page.goto(url, wait_until="networkidle")
        expect(page.get_by_text("Evaluation only.", exact=False)).to_be_visible()
    if verify:
        expect(page.get_by_role("button", name="Seal PDF")).to_have_count(0)
        return page, guard
    show_sealer(page)
    expect(page.locator('optgroup[label="Post-quantum"]')).to_be_disabled()
    return page, guard


def check_app_startup(browser, url):
    context = browser.new_context()
    page = context.new_page()
    page.add_init_script(OBSERVER)
    page.goto(url, wait_until="networkidle")
    if not LOCKED:
        wait_for_offline_resources(page, photo=True)
        public = json.loads((ROOT / "frontend/src/restricted/verification.json").read_text())["wasm"]["sha256"]
        cached = page.evaluate("""async () => (await Promise.all((await caches.keys()).map(async name =>
            (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname)))).flat()""")
        assert [path for path in cached if "qred-go-" in path and path.endswith(".wasm")] == [f"/assets/qred-go-{public}.wasm"]
        assert not any(page.evaluate("counts").values())
        page.get_by_role("button", name="About QRed").click()
        expect(page.get_by_text("Restricted cryptography", exact=True)).to_have_count(0)
        expect(page.locator('a[href*="crypto="]')).to_have_count(0)
        page.goto(url + "/?crypto=restricted")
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

    check_corruption(browser, url, "restricted")


def check_corruption(browser, url, profile):
    source = ROOT / "frontend/src/restricted"
    pins = json.loads((source / "pins.json").read_text())
    if profile == "verify":
        pins.update(json.loads((source / "verification.json").read_text()))
    for kind, extension in (("worker", "js"), ("wasm", "wasm")):
        path = SITE / "assets" / ("qred-go-" + pins[kind]["sha256"] + "." + extension)
        changed = bytearray(path.read_bytes())
        changed[-1] ^= 1
        context = browser.new_context()
        page = context.new_page()
        page.add_init_script(OBSERVER)
        page.route(url + "/assets/" + path.name, lambda route: route.fulfill(body=bytes(changed)))
        page.goto(url + "/?crypto=" + profile)
        expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped")
        expect(page.get_by_role("button", name="Seal PDF")).to_have_count(0)
        assert page.evaluate("responses === 0")
        context.close()


def check_scanner(page, verify=False):
    path, = (SITE / "assets").glob("photoScan.worker-*.js")
    for requested in (True, False):
        result = page.evaluate("""([url, requested, verify]) => new Promise((resolve, reject) => {
          const thread = new Worker(url, {type:"module", name:verify ? "qred-verify" : "qred-restricted"});
          const timeout = setTimeout(() => reject(new Error("No scanner response")), 10000);
          thread.onerror = () => reject(new Error("Scanner worker failed"));
          thread.onmessage = ({data}) => {
            clearTimeout(timeout);
            thread.terminate();
            resolve(data);
          };
          thread.postMessage({ live:true, restricted:verify || requested, verificationOnly:verify && requested,
            image:{data:new Uint8ClampedArray(64 * 64 * 4), width:64, height:64} });
        })""", ["/assets/" + path.name, requested, verify])
        if requested:
            assert result["action"]["status"] == "continue", result
        else:
            assert result.get("moduleFailed"), result


def reject_fault(browser, url, fault):
    page, guard = start(browser, url)
    if APP:
        wait_for_offline_resources(page)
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


def check_receipt(page, sealed, public):
    show_file_inputs(page)
    counts = page.evaluate("counts")
    show_seal_details(page)
    issuer = page.get_by_label("Open issuer public key file", exact=True)
    issuer.set_input_files(public)
    pdf = page.get_by_label("Open PDF to verify", exact=True)
    proof = page.get_by_role("region", name="PDF file verification", exact=True)
    pdf.set_input_files(sealed)
    expect(proof).to_have_attribute("data-status", "matched", timeout=60000)
    checked = page.evaluate("counts")
    assert checked["verify"] > counts["verify"] and checked["digest"] > counts["digest"], checked
    issuer.set_input_files({"name": "other.txt", "mimeType": "text/plain", "buffer": DEMO_PUBLIC_KEY.encode()})
    expect(proof).to_have_attribute("data-status", "untrusted", timeout=60000)
    issuer.set_input_files(public)
    expect(proof).to_have_attribute("data-status", "matched", timeout=60000)
    changed = bytearray(sealed.read_bytes())
    changed[7] = ord("6") if changed[7] != ord("6") else ord("7")
    pdf.set_input_files({"name": "changed.pdf", "mimeType": "application/pdf", "buffer": bytes(changed)})
    expect(proof).to_have_attribute("data-status", "invalid", timeout=60000)
    return checked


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
    checked = check_receipt(page, sealed, tmp / "public.txt")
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


def check_default(browser, url, examples):
    context = browser.new_context()
    guard = OfflineNetworkGuard(context, url, build=SITE)
    page = context.new_page()
    page.add_init_script(OBSERVER)
    page.goto(url, wait_until="networkidle")
    prepare_text_for_offline(page)
    wait_for_offline_resources(page, pdf=True, photo=True)
    context.set_offline(True)
    page.reload(wait_until="networkidle")
    guard.block()
    expect(page.get_by_role("button", name="File", exact=True)).to_be_visible()
    expect(page.locator(".qred-crypto-banner")).to_have_count(0)
    mark = page.get_by_role("button", name="QRed home").locator("img")
    assert mark.get_attribute("src").startswith("data:image/svg+xml,")
    assert not any(page.evaluate("counts").values())
    sealed = examples / "example.pdf"
    checked = check_receipt(page, sealed, examples / "public-key.txt")
    assert checked["verify"] >= 4 and checked["digest"] > 3, checked
    assert not any(checked[op] for op in ("generate", "derive", "sign"))

    # An otherwise valid signature must never succeed through another
    # provider if the module's service indicator is absent.
    page.evaluate("window.fault = 'verify-indicator'")
    pdf = page.get_by_label("Open PDF to verify", exact=True)
    proof = page.get_by_role("region", name="PDF file verification", exact=True)
    pdf.set_input_files(sealed)
    expect(page.get_by_role("alert").filter(has_text="QRed seal verification unavailable")).to_be_visible(timeout=60000)
    expect(proof).to_have_attribute("data-status", "unavailable", timeout=60000)
    assert page.evaluate("faults === 1")
    page.evaluate("window.fault = null")
    pdf.set_input_files({"name": "retry.pdf", "mimeType": "application/pdf", "buffer": sealed.read_bytes()})
    expect(proof).to_have_attribute("data-status", "unavailable", timeout=60000)
    expect(proof.get_by_text("Exact sealed PDF — unchanged")).to_have_count(0)
    show_sealer(page)
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    expect(page.locator('optgroup[label="Post-quantum"]')).to_be_enabled()
    page.get_by_role("button", name="Generate key pair", exact=True).click()
    expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")
    expect(page.get_by_text("QRed seal verification unavailable", exact=False)).not_to_be_visible()
    # Exercise both page and final-receipt self-checks after the public verifier stopped.
    with TemporaryDirectory() as tmp:
        source = Path(tmp) / "fictional.pdf"
        make_simple_pdf(str(source))
        page.get_by_label("Open PDF", exact=True).set_input_files(source)
        choose_layout(page, "legal-footer")
        saved, result = stamp_and_save(page, source, Path(tmp) / "sealed.pdf")
        assert result["version"] == "3" and b"%QRED-FINAL-PDF-1 " in saved.read_bytes()
    assert not any(page.evaluate("counts")[op] for op in ("generate", "derive", "sign"))
    guard.assert_quiet()
    context.close()


def check_verification(browser, url, examples):
    check_corruption(browser, url, "verify")
    for fault in ("generate", "derive", "sign", "verify-indicator", "positive", "binary"):
        context = browser.new_context()
        page = context.new_page()
        page.add_init_script(OBSERVER + f"\nwindow.fault = {json.dumps(fault)};")
        page.goto(url + "/?crypto=verify")
        expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped", timeout=15000)
        assert page.evaluate("faults === 1"), fault
        if fault in ("generate", "derive", "sign", "binary"):
            assert page.evaluate("lastEmpty"), fault
        context.close()
    if VERIFY_BUILD:
        assert not (SITE / "_worker.js").exists() and not (SITE / "_routes.json").exists()
        assert len(list((SITE / "assets").glob("qred-go-*.wasm"))) == 1
        assert json.loads((SITE / "manifest.json").read_text())["name"] == "QRed — Verify Documents"
        context = browser.new_context()
        page = context.new_page()
        page.goto(url)
        expect(page.locator(".qred-crypto-banner")).to_contain_text("Verification only")
        page.goto(url + "/?crypto=restricted")
        expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped")
        context.close()

    page, guard = start(browser, url, verify=True)
    page.evaluate("location.hash = '/seal'")
    expect(page.locator(".qred-check-group")).to_be_visible()
    expect(page.locator("#pdf-stamp-tool")).to_have_count(0)
    prepare_text_for_offline(page)
    wait_for_offline_resources(page, pdf=True, photo=True)
    assert page.evaluate("async () => (await (await caches.match('/manifest.json')).json()).start_url === '/app/'")
    guard.block()
    page.reload(wait_until="networkidle")
    expect(page.locator(".qred-crypto-banner")).to_contain_text("Verification only")
    check_scanner(page, verify=True)
    public = examples / "public-key.txt"
    check_receipt(page, examples / "example.pdf", public)
    page.get_by_role("button", name="Module details").click()
    expect(page.get_by_text("Sign the issuer registry", exact=True)).to_have_count(0)
    page.get_by_text("Deployment evidence", exact=True).click()
    expect(page.get_by_text("Review a user port", exact=False)).to_have_count(0)
    with page.expect_download() as report:
        page.get_by_role("button", name="Save evidence report", exact=True).click()
    raw = report.value.path().read_text()
    evidence = json.loads(raw)
    assert evidence["environment"] == {"basis": "capability-checks", "coverageAssessed": False}
    assert not evidence["validatedDeployment"] and not evidence["deploymentAuthorized"]
    assert evidence["build"]["locked"] is VERIFY_BUILD and evidence["build"]["profile"] == "verify"
    assert evidence["build"]["commit"] == json.loads((SITE / "build-info.json").read_text())["commit"]
    pins = evidence["build"]["pins"]
    assert "verifyonly.go" in pins["caller"] and "private.go" not in pins["caller"]
    assert pins["wasm"] == json.loads((ROOT / "frontend/src/restricted/verification.json").read_text())["wasm"]
    assert evidence["module"]["moduleRecheckedAssets"]
    assert evidence["module"]["privateOperations"] == "disabled"
    counts = evidence["module"]["approvedRequestsIncludingStartup"]
    assert counts == page.evaluate("counts") and not any(counts[op] for op in ("generate", "derive", "sign"))
    for forbidden in ("example.pdf", "changed.pdf", page.evaluate("navigator.userAgent"), public.read_text().strip()):
        assert forbidden not in raw
    page.get_by_role("button", name="Back", exact=True).click()
    page.evaluate("window.fault = 'verify-indicator'")
    page.get_by_label("Open PDF to verify", exact=True).set_input_files(examples / "example.pdf")
    expect(page.get_by_role("alert")).to_contain_text("Restricted session stopped", timeout=60000)
    expect(page.get_by_role("button", name="Save evidence report")).to_have_count(0)
    assert page.evaluate("faults === 1")
    guard.assert_quiet()
    page.context.close()
    return evidence


def main():
    if sys.argv[1:] and not APP:
        raise SystemExit("Usage: check.py [--app [--locked|--verify]]")
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    target = ROOT / "test-artifacts/level1-app" if APP else OUT
    target.mkdir(parents=True, exist_ok=True)
    report = target / ("verification.json" if VERIFY_BUILD else "evidence.json")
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
            fixtures = target / "examples"
            if VERIFY_BUILD:
                session = check_verification(browser, url, fixtures)
                report.write_text(json.dumps(dict(session=session, siteSHA256=manifest.hexdigest(), browser=browser.version,
                                                  offline=True, observedNetworkAttempts=0), indent=2) + "\n")
                print(f"Verification-only distribution passed in Chromium {browser.version}")
                return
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
                if not LOCKED:
                    fixtures.mkdir(exist_ok=True)
                    for name, contents in examples.items():
                        (fixtures / name).write_bytes(contents)
                    check_default(browser, url, fixtures)
                    package["verificationOnly"] = check_verification(browser, url, fixtures)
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

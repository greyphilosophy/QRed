"""Offline photo-file checking and missing OCR resource recovery."""

import io
import json
import os
import re
import zipfile
import pytest
from playwright.sync_api import expect
from browser_helpers import (continue_to_page_review, start_camera, browse_files, OfflineNetworkGuard,
                             prepare_text_for_offline, wait_for_offline_resources)
from photo_verification_helpers import (
    PUBLIC_KEY,
    ROOT,
    dated_form_photos,
    prepare_reader,
)


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
@pytest.mark.parametrize("legacy", [False, True], ids=["single-photo", "older-burst"])
def test_browse_files_reads_one_original_offline(browser, dated_form_photos, path, legacy):
    first = dated_form_photos["original"]["buffer"]
    archive = io.BytesIO()
    compression = zipfile.ZIP_DEFLATED if legacy else zipfile.ZIP_STORED
    with zipfile.ZipFile(archive, "w", compression) as saved:
        if legacy:
            saved.write(ROOT / "tests" / "qr_test_plain.png", "exposure-02.png")
        saved.writestr("exposure-01.jpg", first)
    context = browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 360, "height": 800},
                                  service_workers="allow")
    try:
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        guard = OfflineNetworkGuard(context, base)
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page = context.new_page()
        page.goto(base + path, wait_until="networkidle")
        if path == "/verify.htm":
            page.locator("#publicKeyFileInput").set_input_files({
                "name": "key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode()})
        prepare_reader(page)
        wait_for_offline_resources(page, photo=True)
        guard.block()
        page.evaluate("""() => {
            window.scanHasExtras = [];
            window.Worker = class extends Worker {
                postMessage(data, ...args) {
                    if (data.image && !data.prepareReading) scanHasExtras.push("burst" in data);
                    return super.postMessage(data, ...args);
                }
            };
        }""")
        for data in [b"incomplete", archive.getvalue()]:
            with page.expect_file_chooser() as picked:
                browse_files(page)
            chooser = picked.value
            assert chooser.element.evaluate("e => !e.accept && !e.multiple && !e.hasAttribute('capture')")
            chooser.set_files({"name": "QRed-scan-photo.ZIP", "mimeType": "application/octet-stream", "buffer": data})
            if data == b"incomplete":
                expect(page.get_by_text("This ZIP could not be opened.", exact=False)).to_be_visible()
        continue_to_page_review(page)
        review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
        expect(review.get_by_role("heading", name=re.compile("Seal: authenticated"))).to_be_visible(timeout=30000)
        assert page.evaluate("scanHasExtras") == [False]
        guard.assert_quiet()
    finally:
        context.close()


def test_missing_ocr_resource_stops_before_camera_and_retries(browser):
    context = browser.new_context(service_workers="block")
    try:
        page = context.new_page()
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        context.route("**/ocr/v1/eng.traineddata.gz", lambda route: route.fulfill(status=404, body="Unavailable"))
        page.goto(base_url, wait_until="networkidle")
        page.evaluate("() => { window.__cameraRequests = 0; navigator.mediaDevices.getUserMedia = async () => { window.__cameraRequests++; throw Error('No test camera'); }; }")
        start_camera(page)
        expect(page.get_by_role("alert").filter(has_text="could not load")).to_be_visible(timeout=20000)
        assert page.evaluate("window.__cameraRequests") == 0
        context.unroute("**/ocr/v1/eng.traineddata.gz")
        page.get_by_role("button", name="Retry camera", exact=True).click()
        # Camera retry only prepares OCR. It must reach camera access after the
        # language data recovers, without claiming full offline readiness when
        # this context deliberately blocks service workers.
        page.wait_for_function("window.__cameraRequests === 1", timeout=60000)
        expect(page.get_by_role("alert").filter(has_text="No test camera")).to_be_visible()
        assert page.evaluate("window.__cameraRequests") == 1
        expect(page.get_by_role("button", name="Offline text checking ready", include_hidden=True)).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("path", ["/", "/app/", "/verify.htm"])
def test_first_visit_installation_survives_offline_reload(browser, path):
    # A second online load would let the service worker cache the missing HTML and mask this failure.
    context = browser.new_context(service_workers="allow")
    try:
        page = context.new_page()
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base + path, wait_until="networkidle")
        if path != "/verify.htm":
            urls = page.evaluate("performance.getEntriesByType('resource').map(entry => entry.name)")
            for source in ("dotgov", "vci", "ror", "fdic"):
                assert any(f"/assets/{source}-" in url and url.endswith(".js") for url in urls), source
        # No preparation button, PDF, camera, or OCR action before disconnecting.
        wait_for_offline_resources(page, pdf=True, photo=True)
        cached = page.evaluate("""async () => (await Promise.all((await caches.keys()).map(async name =>
            (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname)))).flat()""")
        assert {"/", "/app/", "/verify.htm", "/manifest.json", "/ocr/v1/worker.min.js",
                "/ocr/v1/eng.traineddata.gz"}.issubset(cached)
        manifest, = (ROOT / "frontend/build/pdfjs").glob("*/offline.json")
        pdf = json.loads(manifest.read_text())
        assert {f"/pdfjs/{pdf['version']}/{item['path']}" for item in pdf["files"]}.issubset(cached)
        assert len([path for path in cached if path.endswith("-lstm.wasm.js")]) == 1
        assert len([path for path in cached if "qred-go-" in path and path.endswith(".wasm")]) == 1
        assert not any(path.startswith(("/api/", "/registry/")) for path in cached)
        context.set_offline(True)
        page.reload(wait_until="networkidle")
        expect(page.get_by_role("button", name="Browse files" if path == "/verify.htm" else "File", exact=True)).to_be_visible()
        # Reopening a prepared release should not re-read every local asset.
        urls = page.evaluate("performance.getEntriesByType('resource').map(entry => entry.name)")
        assert not any("/pdfjs/" in url or "/ocr/" in url or "/assets/pdf.worker" in url for url in urls)
        prepare_text_for_offline(page)
        if path != "/verify.htm":
            # Preparing in Chrome should also prepare the app icon, and vice versa.
            other = "/app/" if path == "/" else "/"
            page.goto(base + other, wait_until="networkidle")
            assert page.url == base + other
            expect(page.get_by_role("button", name="File", exact=True)).to_be_visible()
            prepare_text_for_offline(page)
    finally:
        context.close()

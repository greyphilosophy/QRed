"""Production browser workflows shared by the synthetic regression tests."""
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect

BASE_URL = os.environ.get("QRED_BASE_URL", "http://localhost:3000")


def copy_pdf_without_final_receipt(source, destination):
    """Exercise content/OCR verification without changing any rendered pixels.

    New downloads carry an exact-file receipt, whose successful path must skip
    OCR. Remove just that terminal comment so regression controls keep testing
    the independent comparison needed for legacy files and paper copies.
    """
    data = Path(source).read_bytes()
    body, count = re.subn(
        rb"(?m)^%QRED-FINAL-PDF-1 [A-Za-z0-9_-]+\n(?=startxref\n[1-9][0-9]*\n%%EOF\Z)",
        b"", data,
    )
    assert count == 1, "Fresh sealed PDF must carry exactly one final-file receipt"
    Path(destination).write_bytes(body)
    return {"removedBytes": len(data) - len(body),
            "deliveredSha256": hashlib.sha256(data).hexdigest(),
            "comparisonSha256": hashlib.sha256(body).hexdigest()}


def continue_to_page_review(page, *, timeout=30000):
    """Follow the same signer-first review path on both verification screens."""
    page.get_by_role("button", name="Continue to page review", exact=True).click(timeout=timeout)


def next_reading_on_page(review):
    """Follow the guided order through intervening pages until this page returns."""
    active = review.page.locator(".photo-result")
    visited = set()
    while True:
        position = (active.get_attribute("aria-label"), active.locator(".photo-finding-heading").inner_text())
        assert position not in visited, f"Review navigation repeated {position}"
        visited.add(position)
        active.get_by_role("button", name=re.compile(r"^Next (reading|page to review)$")).click()
        if review.is_visible():
            return


def start_camera(page):
    """Use the task entry on the homepage or the standalone verifier control."""
    for label in ("Camera", "Scan more pages", "Check document"):
        button = page.get_by_role("button", name=label, exact=True)
        if button.count() and button.first.is_visible():
            button.first.click()
            return
    raise AssertionError("No visible camera entry point")


def browse_files(page):
    for label in ("File", "Browse files"):
        button = page.get_by_role("button", name=label, exact=True)
        if button.count() and button.first.is_visible():
            button.first.click()
            return
    raise AssertionError("No visible saved-file entry point")


def show_check(page):
    view = page.locator('[data-qred-view="check"]')
    if view.count() and not view.is_visible():
        page.get_by_role("button", name="QRed home", exact=True).click()
        resume = page.get_by_role("button", name="Return to document check", exact=True)
        if resume.count():
            resume.click()
        else:
            # Open the real File path and cancel its native picker; callers
            # then exercise the PDF/image input or preparation control.
            with page.expect_file_chooser() as chooser:
                page.get_by_role("button", name="File", exact=True).click()
            chooser.value.set_files([])


def show_sealer(page):
    view = page.locator('[data-qred-view="seal"]')
    if not view.count() or not view.is_visible():
        home = page.get_by_role("button", name="QRed home", exact=True)
        if home.count():
            home.click()
        page.get_by_role("button", name="Seal PDF", exact=True).click()


def choose_layout(page, value):
    labels = {
        "watermark-sheets": "Watermarks", "seal-sheets": "Separate seal pages",
        "automatic": "Watermarks with footer fallback", "watermark": "Watermarks with footer fallback",
        "legal-footer": "Larger pages", "shrink-footer": "Smaller content",
    }
    page.get_by_role("button", name="Change layout", exact=True).click()
    if value not in ("watermark-sheets", "seal-sheets"):
        more = page.locator(".seal-more-layouts")
        if more.get_attribute("open") is None:
            more.locator("summary").click()
    page.get_by_role("radio", name=labels[value], exact=True).check()
    page.get_by_role("button", name="Use this layout", exact=True).click()


def wait_for_offline_resources(page, *, pdf=False, photo=False):
    page.wait_for_function("navigator.serviceWorker.controller?.state === 'activated'", timeout=10000)
    if photo:
        page.wait_for_function(r"""async () => {
            const entries = await Promise.all((await caches.keys()).map(async key =>
                (await (await caches.open(key)).keys()).map(request => request.url)));
            return entries.flat().some(url => /\/assets\/photoScan\.worker-[\w-]+\.js$/.test(url));
        }""", timeout=10000)
    if pdf:
        page.wait_for_function(r"""async () => {
            const entries = await Promise.all((await caches.keys()).map(async key =>
                (await (await caches.open(key)).keys()).map(request => request.url)));
            return entries.flat().some(url => /\/assets\/pdf\.worker\.min-[\w-]+\.mjs$/.test(url));
        }""", timeout=10000)


class OfflineNetworkGuard:
    """Allow public resource preparation, then observe and block real traffic.

    Install before creating a page. Routing disables ordinary HTTP caching;
    service-worker cache reads remain available. WebSockets never connect.
    """
    def __init__(self, context, base_url=BASE_URL, *, build=None):
        self.context = context
        self.preparing = True
        self.attempts = []
        self.origin = urlsplit(base_url)
        if build is None:
            build = Path(__file__).resolve().parents[1] / "frontend" / "build"
        assert (build / "index.html").is_file(), "Build the production frontend before this test"
        self.public_paths = {"/" + path.relative_to(build).as_posix() for path in build.rglob("*") if path.is_file()}
        self.public_paths.update({"/", "/api/keys/default"})
        mirrors = Path(__file__).resolve().parents[1] / "frontend/src/registry/statusMirrors.json"
        for source in json.loads(mirrors.read_text()):
            assert re.fullmatch(r"/registry/status/[A-Za-z0-9_-]+\.json", source["path"])
            self.public_paths.add(source["path"])
        if "/app/index.html" in self.public_paths:
            self.public_paths.add("/app/")
        context.route(re.compile(r"^https?://"), self._http)
        context.route_web_socket(re.compile(r"^wss?://"), lambda socket: self.attempts.append(f"WebSocket {socket.url}"))

    def _http(self, route):
        request, target = route.request, urlsplit(route.request.url)
        if (self.preparing and request.method == "GET" and request.post_data is None
                and (target.scheme, target.netloc) == (self.origin.scheme, self.origin.netloc)
                and target.path in self.public_paths and not target.query):
            route.continue_()
        else:
            self.attempts.append(f"{request.method} {request.url}")
            route.abort("blockedbyclient")

    def block(self, *, offline=True):
        self.assert_quiet()
        self.preparing = False
        self.context.set_offline(offline)

    def allow_resources(self):
        self.preparing = True
        self.context.set_offline(False)

    def assert_quiet(self):
        assert self.attempts == [], "Unexpected network traffic: " + repr(self.attempts)

    def check_instrumentation(self, page):
        self.assert_quiet()
        self.preparing = False
        origin = f"{self.origin.scheme}://{self.origin.netloc}"
        socket_probe = f"WebSocket {origin.replace('http', 'ws', 1)}/__privacy_socket_probe__"
        page.evaluate("() => fetch('/__privacy_page_probe__', {method: 'POST'}).catch(() => {})")
        self.context.service_workers[0].evaluate("() => fetch('/__privacy_worker_probe__').catch(() => {})")
        page.evaluate("() => { new WebSocket(location.origin.replace(/^http/, 'ws') + '/__privacy_socket_probe__'); }")
        for _ in range(50):
            if socket_probe in self.attempts:
                break
            page.wait_for_timeout(100)
        # Clearing the whole log would hide unrelated traffic during the probes.
        for probe in [f"POST {origin}/__privacy_page_probe__", f"GET {origin}/__privacy_worker_probe__", socket_probe]:
            assert probe in self.attempts, f"Guard missed {probe}"
            self.attempts.remove(probe)
        assert not self.attempts, f"Unexpected requests during guard check: {len(self.attempts)}"


def stamp_and_save(page, source, destination=None):
    """Stamp through the real UI; return the saved PDF path and fresh seal result."""
    show_sealer(page)
    page.get_by_label("Open PDF", exact=True).set_input_files(source)
    page.evaluate("window.__qredTestMode = true; window.__lastSealResult = null")
    with page.expect_download(timeout=60000) as saved:
        page.get_by_role("button", name="Seal and save PDF", exact=True).click()
        page.wait_for_function("""() => window.__lastSealResult ||
            document.querySelector('#stamp-result')?.textContent.includes('PDF sealing failed:')""", timeout=60000)
        message = page.locator("#stamp-result").inner_text()
        assert "PDF sealing failed:" not in message, message
    if destination is None:
        path = Path(saved.value.path())
    else:
        path = Path(destination)
        saved.value.save_as(path)
    assert path.read_bytes().startswith(b"%PDF-"), "The saved seal is not a PDF"
    expect(page.locator("#stamp-result")).to_contain_text("in this browser.")
    return path, page.evaluate("window.__lastSealResult")


def show_seal_details(page):
    show_check(page)
    details = page.locator("details").filter(has=page.get_by_text("Seal details and recovered text", exact=True))
    if details.get_attribute("open") is None:
        details.locator("summary").first.click()


def show_file_inputs(page):
    show_check(page)
    summary = page.get_by_text("Open a document file", exact=True)
    if summary.count() and summary.locator("..").get_attribute("open") is None:
        summary.click()


def prepare_text_for_offline(page):
    show_check(page)
    summary = page.locator("summary").filter(has_text=re.compile(r"^Prepare for offline checking$"))
    if summary.locator("..").get_attribute("open") is None:
        summary.click()
    if not page.get_by_role("button", name="Offline text checking ready", include_hidden=True).count():
        page.get_by_role("button", name="Prepare offline checking", exact=True).click()
        expect(page.get_by_role("button", name="Offline text checking ready", include_hidden=True)).to_have_count(1, timeout=60000)
    page.wait_for_load_state("networkidle")


# The still source is rendered independently at its native size. The preview may
# be smaller; these mocks test browser wiring, not physical camera resolution.
NATIVE_PHOTO_CAMERA_SCRIPT = """() => {
    window.__syntheticStillRequests ??= [];
    window.ImageCapture = class {
        async getPhotoCapabilities() {
            const source = window.__syntheticNativePhoto;
            return {
                imageWidth: {min: 1, max: source.naturalWidth || source.width},
                imageHeight: {min: 1, max: source.naturalHeight || source.height},
            };
        }
        async takePhoto(settings) {
            window.__syntheticStillRequests.push(settings);
            const source = window.__syntheticNativePhoto;
            const still = document.createElement('canvas');
            still.width = source.naturalWidth || source.width;
            still.height = source.naturalHeight || source.height;
            still.getContext('2d').drawImage(source, 0, 0);
            return new Promise(resolve => still.toBlob(resolve, 'image/png'));
        }
    };
}"""


def observe_document_scan_requests(page):
    """Observe metadata only, without replacing the real quality/decoder worker."""
    page.evaluate("""() => {
        window.__documentScanRequests = [];
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
            postMessage(message, transfer) {
                if (message.image) __documentScanRequests.push({
                    width: message.image.width, height: message.image.height,
                    live: !!message.live, captureOnly: !!message.captureOnly,
                    prepareReading: !!message.prepareReading,
                });
                super.postMessage(message, transfer);
            }
        };
    }""")


def assert_document_preview_not_decoded(page):
    requests = page.evaluate("window.__documentScanRequests")
    previews = [request for request in requests if request["live"]]
    assert previews, "Expected real video quality/framing work"
    assert all(request["captureOnly"] for request in previews), requests
    return [request for request in requests if not request["live"] and not request["prepareReading"]]

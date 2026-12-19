"""Offline checks of the actual W3C QR, synthetic print and an altered credential."""
import base64
import hashlib
import io
import json
import re
import subprocess
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from browser_helpers import (
    BASE_URL, NATIVE_PHOTO_CAMERA_SCRIPT, OfflineNetworkGuard, browse_files, prepare_text_for_offline,
    wait_for_offline_resources,
)
from fixture_support import ROOT, fixture_path


def _altered_birth_year(source):
    """Change 2023 to 2022 in the signed claim, preserving the original signature."""
    with Image.open(source) as image:
        rgba = image.convert("RGBA")
    # The year starts at an odd byte offset in Example 1. Re-encode whole
    # Base45 pairs so every byte outside this date stays exactly as published.
    return subprocess.run(["node", "-e", """
        const pixels = new Uint8ClampedArray(require("node:fs").readFileSync(0));
        const {data} = require("jsqr")(pixels, Number(process.argv[1]), Number(process.argv[2]));
        function pairs(text) {
            const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
            const bytes = Buffer.from(text);
            let result = "";
            for (let i = 0; i < bytes.length; i += 2) {
                const n = bytes.readUInt16BE(i);
                result += alphabet[n % 45] + alphabet[Math.floor(n / 45) % 45] + alphabet[Math.floor(n / 2025)];
            }
            return result;
        }
        const from = pairs("023-10-05T"), to = pairs("022-10-05T");
        const index = data.indexOf(from);
        if (index < 5 || (index - 5) % 3 || index !== data.lastIndexOf(from)) throw Error("Unexpected date encoding");
        const qr = [{data: data.replace(from, to), mode: "alphanumeric"}];
        require("qrcode").toBuffer(qr, {errorCorrectionLevel: "L"}).then(png => process.stdout.write(png));
    """, str(rgba.width), str(rgba.height)], cwd=ROOT / "frontend", input=rgba.tobytes(),
        stdout=subprocess.PIPE, check=True).stdout


def _compare_separate_date(result):
    image = Image.new("RGB", (320, 80), "white")
    ImageDraw.Draw(image).text((160, 40), "2022-10-05", fill="black", anchor="mm",
                               font=ImageFont.truetype("DejaVuSans.ttf", 42))
    png = io.BytesIO()
    image.save(png, format="PNG")
    result.get_by_role("button", name="Check printed birth date").click()
    with result.page.expect_file_chooser() as picker:
        result.get_by_role("button", name="Choose another photo").click()
    picker.value.set_files({
        "name": "date.png", "mimeType": "image/png", "buffer": png.getvalue(),
    })
    expect(result).to_contain_text("separate photo has no verified link")
    area = result.get_by_role("button", name="Mark a date corner")
    bounds = area.bounding_box()
    area.click(position={"x": 2, "y": 2})
    area.click(position={"x": bounds["width"] - 2, "y": bounds["height"] - 2})
    result.get_by_role("button", name="Read selected date").click()
    _assert_changed_digit(result.locator(".birth-result span"))


def _assert_changed_digit(readings):
    # Highlight the fourth digit. A text-only assertion would also pass
    # if the first or third 2 were incorrectly highlighted in 2022.
    expect(readings).to_have_text(["2023-10-05", "2022-10-05"], timeout=30000)
    marks = readings.locator("mark")
    expect(marks).to_have_text(["3", "2"])
    assert marks.evaluate_all("""marks => marks.map(mark => {
        const before = document.createRange();
        before.selectNodeContents(mark.parentNode);
        before.setEndBefore(mark);
        return before.toString();
    })""") == ["202", "202"]


@pytest.fixture
def offline_page(browser):
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True, pdf=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        yield page
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()


def _open_file(page, file):
    with page.expect_file_chooser() as picker:
        browse_files(page)
    picker.value.set_files(file)
    return page.get_by_role("region", name="W3C credential check")


def _signed_credential(page, file, *, timeout=20000):
    result = _open_file(page, file)
    _assert_unconfirmed_issuer(result, timeout=timeout)
    return result


def _assert_unconfirmed_issuer(result, *, timeout=5000):
    expect(result.get_by_text("Signature matches the key in this barcode.")).to_be_visible(timeout=timeout)
    expect(result.get_by_text("Issuer authority unconfirmed")).to_be_visible()
    expect(result.get_by_text("Revocation status unavailable")).to_be_visible()
    expect(result.get_by_text("https://hospital.example/issuer", exact=True)).to_be_visible()


def _finish(page):
    page.get_by_role("button", name="Finish & clear", exact=True).click()
    expect(page.locator("body")).not_to_contain_text("Tim Doe")
    expect(page.locator(".review-reading")).to_have_count(0)


def test_public_build_ignores_previously_signed_qred_list_offline(browser):
    # Even a genuine, unexpired cached QRed release must not become a trust source after upgrade.
    assert not (ROOT / "frontend/build/registry/issuers.jws").exists()
    token = (ROOT / "frontend/src/registry/archived-issuers.jws").read_bytes()
    payload = json.loads(base64.urlsafe_b64decode(token.split(b".")[1] + b"=="))
    context = browser.new_context(service_workers="allow")
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.clock.set_fixed_time(datetime.fromisoformat(payload["issuedAt"].replace("Z", "+00:00")))
        cached = dict(version=payload["version"], issuedAt=payload["issuedAt"], token=token.decode().strip())
        page.add_init_script(f"localStorage.setItem('qred.registry.v1.qred', {json.dumps(json.dumps(cached))})")
        paths = []
        context.on("request", lambda req: paths.append(req.url))
        page.goto(BASE_URL, wait_until="networkidle")
        assert page.evaluate("localStorage.getItem('qred.registry.v1.qred')") == json.dumps(cached)
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        result = _signed_credential(page, fixture_path("w3c-birth-certificate", "example-1-qr.gif"))
        expect(result.locator(".birth-issuer")).to_have_attribute("data-current", "false")
        expect(result).not_to_contain_text("Issuer list updated")
        expect(result).not_to_contain_text("This issuer is not on the list.")
        assert not any("/registry/issuers.jws" in url or "/api/registry/freshness" in url for url in paths)
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()


def test_birth_credential_checks_the_signature_without_trusting_the_issuer(offline_page):
    page = offline_page
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    changed = _altered_birth_year(source)
    result = _signed_credential(page, source)
    result.locator("summary").filter(has_text="Signed fields").click()
    expect(result.get_by_text("Tim Doe", exact=True).first).to_be_visible()
    _compare_separate_date(result)
    date = result.locator(".review-reading")
    expect(date).to_contain_text("2023-10-05")
    date.get_by_role("button", name="Difference found").click()
    result.get_by_role("button", name="Review summary", exact=True).click()
    expect(result.locator(".review-summary")).to_contain_text("1 different")
    expect(page.locator(".verification-result")).to_have_count(0)
    expect(page.locator("body")).not_to_contain_text("VC1-R")
    _finish(page)

    result = _open_file(page, {"name": "changed.png", "mimeType": "image/png", "buffer": changed})
    expect(result.get_by_role("alert")).to_contain_text("Signature check failed", timeout=20000)
    expect(result.get_by_role("group")).to_have_count(0)
    expect(result).not_to_contain_text("Signature matches")
    expect(result).not_to_contain_text("Tim Doe")
    expect(page.locator(".verification-result")).to_have_count(0)


def _certificate(source, year, *, pdf, stacked=False):
    image = Image.new("RGB", (1200 if stacked else 900, 1200), "white")
    draw = ImageDraw.Draw(image)
    label = ImageFont.truetype("DejaVuSans.ttf", 26)
    value = ImageFont.truetype("DejaVuSans.ttf", 34)
    for row, (caption, text) in enumerate([
        ("NAME", "Tim Doe"), ("DATE OF BIRTH", f"{year}-10-05"),
        ("GENDER", "Male"), ("BIRTHPLACE", "123 Hospital Rd"),
        ("CITY", "Utopia Town"), ("REGION", "Utopolis"), ("POSTAL CODE", "12345"),
        ("COUNTRY", "Utopia"), ("MOTHER", "Jane Doe"), ("PRIOR NAME", "Jane Smith"),
        ("FATHER", "John Doe"),
    ]):
        y = 35 + 102 * row
        draw.text((48, y), caption, font=label, fill="black")
        draw.text((48, y + 34), text, font=value, fill="black")
    with Image.open(source) as qr:
        image.paste(qr if stacked else qr.resize((372, 372), Image.Resampling.NEAREST), (480, 750))
    data = io.BytesIO()
    if pdf:
        page = Canvas(data, pagesize=(image.width / 2, 600), invariant=True)
        # The covered text still says 2023. Only the visible page pixels
        # reveal the edit, so trusting the PDF text layer must fail this test.
        page.drawString(24, 500, "Date of birth: 2023-10-05")
        page.drawImage(ImageReader(image), 0, 0, width=image.width / 2, height=600)
        page.save()
        return {"name": "certificate.pdf", "mimeType": "application/pdf", "buffer": data.getvalue()}
    image.save(data, format="PNG")
    return {"name": "certificate.png", "mimeType": "image/png", "buffer": data.getvalue()}


def test_automatic_birth_year_review_uses_visible_pixels_offline(offline_page):
    page = offline_page
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    result = _signed_credential(page, _certificate(source, 2023, pdf=False))
    expect(result.locator(".birth-field[data-field=birthDate]")).to_have_attribute("data-status", "match", timeout=30000)
    expect(result.locator(".birth-field[data-status=match]")).to_have_count(11)
    expect(result.locator(".review-reading")).to_have_count(0)
    # The issuer warning must survive the switch from reading the signature
    # to showing the finished OCR result, even when every field matches.
    summary = result.locator(".review-summary")
    expect(summary).to_be_visible()
    _assert_unconfirmed_issuer(result)
    expect(result.locator(".photo-full-page")).to_be_hidden()
    expect(page.locator("#qr-image")).to_be_hidden()
    expect(result.get_by_text("Issuer authority unconfirmed")).to_be_in_viewport()
    expect(summary.get_by_role("button", name="Check another document")).to_be_in_viewport(ratio=1)
    result.get_by_role("button", name="View full page", exact=True).click()
    expect(result.locator(".photo-stage .photo-word.matched").first).to_be_visible()
    result.get_by_role("button", name="Back to summary", exact=True).click()
    expect(summary).to_be_visible()
    expect(result.get_by_text("Issuer authority unconfirmed")).to_be_in_viewport()
    expect(result.locator(".photo-full-page")).to_be_hidden()
    result.get_by_role("button", name="Review all fields", exact=True).click()
    expect(result.locator(".review-reading")).to_be_visible()
    page.go_back()
    expect(summary).to_be_visible()
    result.get_by_role("button", name="Check another document", exact=True).click()
    expect(page.get_by_role("button", name="File", exact=True)).to_be_visible()
    expect(page.locator("body")).not_to_contain_text("Tim Doe")
    expect(result).to_have_count(0)

    for pdf in (False, True):
        result = _signed_credential(page, _certificate(source, 2022, pdf=pdf), timeout=60000)
        # No clicks or crop coordinates between opening the page and the first
        # reading. A valid signature must not hide a changed printed year.
        reading = result.locator(".photo-differences .review-reading")
        expect(reading.locator(".birth-observed")).to_be_visible(timeout=30000)
        expect(result.locator(".review-summary")).to_be_hidden()
        expect(result.locator(".birth-field[data-field=birthDate]")).to_have_attribute("data-status", "different")
        expect(result.locator(".birth-field[data-status=match]")).to_have_count(10)
        expect(result.locator(".photo-stage .photo-word.different.current-finding")).to_be_visible()
        _assert_changed_digit(reading.locator(".review-reference .review-text, .birth-observed .review-text"))
        expect(reading.get_by_role("img", name="Magnified photo difference")).to_be_visible()
        # The fourth digit is centered near (124, 190) on the 900 × 1200 raster.
        # A page-sized box or a location on the QR would be useless for review.
        mark = reading.locator(".difference-location-mark.different")
        expect(mark).to_have_count(1)
        x, y, width, height = mark.evaluate("""r => {
            const box = r.getBBox(), page = r.ownerSVGElement.viewBox.baseVal;
            return [box.x * 900/page.width, box.y * 1200/page.height,
                    box.width * 900/page.width, box.height * 1200/page.height];
        }""")
        assert x < 124 < x + width and y < 190 < y + height and width < 300 and height < 65
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        reading.get_by_role("button", name="Difference found", exact=True).click()
        if pdf:
            expect(reading).to_contain_text("Embedded PDF text")
            expect(reading).to_contain_text("2023-10-05")
            reading.get_by_role("button", name="Can't tell", exact=True).click()
        expect(result.locator(".review-summary")).to_contain_text("1 different")
        _finish(page)


def test_two_independent_pdf417_credentials_in_one_photo(offline_page):
    page = offline_page
    photo = Image.new("RGB", (1000, 760), "white")
    for name, y in (("license", 10), ("birth", 405)):
        with Image.open(fixture_path("w3c-pdf417", name + ".png")) as symbol:
            photo.paste(symbol, (10, y))
    data = io.BytesIO()
    photo.save(data, format="PNG")
    result = _open_file(page, {"name": "two.png", "mimeType": "image/png", "buffer": data.getvalue()})
    nav = page.get_by_role("navigation", name="Independent credentials")
    expect(nav).to_contain_text("Credential 1 of 2", timeout=30000)
    titles = set()
    for index in range(2):
        expect(result).to_contain_text("Test certificate or example key", timeout=15000)
        titles.add(result.locator("h2").inner_text())
        if not index:
            nav.get_by_role("button", name="Next credential").click()
    assert titles == {"Driver’s license credential", "Birth certificate credential"}
    _finish(page)
    expect(nav).to_have_count(0)
    expect(page.locator("body")).not_to_contain_text("Tim Doe")


def test_independent_pdf_reviews_and_private_reports_offline(offline_page):
    page = offline_page
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    pixels = _certificate(source, 2023, pdf=False)["buffer"]
    output = io.BytesIO()
    pdf = Canvas(output, pagesize=(450, 600), invariant=True)
    # Repeating a credential on a different page must not reuse its visual check.
    for number in (1, 2):
        pdf.drawImage(ImageReader(io.BytesIO(pixels)), 0, 0, width=450, height=600)
        if number == 2:
            text = pdf.beginText(24, 498)
            text.setTextRenderMode(3)
            text.setFont("Helvetica", 17)
            text.textOut("2022-10-05")
            pdf.drawText(text)
        pdf.showPage()
    # A broken signature cannot inherit a prior verified result or download.
    changed = _certificate(io.BytesIO(_altered_birth_year(source)), 2023, pdf=False)["buffer"]
    pdf.drawImage(ImageReader(io.BytesIO(changed)), 0, 0, width=450, height=600)
    pdf.showPage()
    pdf.save()
    result = _signed_credential(page, {"name": "private.pdf", "mimeType": "application/pdf",
                                      "buffer": output.getvalue()}, timeout=60000)
    nav = page.get_by_role("navigation", name="Independent credentials")
    expect(nav).to_contain_text("Credential 1 of 3")
    expect(result).to_contain_text("Test certificate or example key")

    def report(number):
        button = result.get_by_role("button", name="Download review report (JSON)")
        expect(button).to_be_visible(timeout=30000)
        with page.expect_download() as download:
            button.click()
        assert download.value.suggested_filename == "qred-review.json"
        raw = download.value.path().read_text()
        for private in ["2022-10-05", "2023-10-05", "Tim", "Doe", "private.pdf", '"12345"', "data:image"]:
            assert private not in raw
        data = json.loads(raw)
        assert data["schema"] == "qred-review-v1" and data["testMaterial"]
        assert data["signature"] == "verified" and data["issuerAtScan"] == "test"
        assert data["credential"] == data["sourcePdfPage"] == number
        assert data["credentialCount"] == 3 and data["fieldsMatchedByOcr"] == 11
        return data

    first = report(1)
    assert first["pdfText"] == "no-text" and first["readings"] == []
    advance = page.get_by_role("button", name="Continue to credential 2 of 3")
    expect(advance).to_be_in_viewport(ratio=1)
    assert advance.bounding_box()["height"] >= 44
    assert nav.get_by_role("button", name="Next credential").bounding_box()["height"] >= 44
    advance.click()
    reading = result.locator(".review-reading")
    expect(reading).to_contain_text("Embedded PDF text", timeout=30000)
    expect(reading).to_contain_text("2022-10-05")
    expect(reading).not_to_contain_text("Signed value")
    reading.get_by_role("button", name="Difference found").click()
    second = report(2)
    assert second["pdfText"] == "review" and second["invisibleText"]
    assert second["readings"] == [{"reading": 1, "kind": "pdf-text", "answer": "differs"}]
    nav.get_by_role("button", name="Previous credential").click()
    assert report(1)["readings"] == []
    nav.get_by_role("button", name="Next credential").click()
    assert report(2)["readings"] == second["readings"]
    nav.get_by_role("button", name="Next credential").click()
    expect(result).to_contain_text("Signature check failed")
    expect(result).not_to_contain_text("Tim Doe")
    expect(result).not_to_contain_text("Test certificate or example key")
    expect(result.get_by_role("button", name="Download review report (JSON)")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


@pytest.fixture(params=[1, 2, 3], ids=["signed-lifetime", "change-driven", "key-dates"])
def registry_site(tmp_path, request):
    site, schema = tmp_path / "site", request.param
    subprocess.run(["node", "tests/registry_fixture.mjs", str(site), str(schema)], cwd=ROOT, check=True)
    challenges = []
    clock = datetime(2026, 12, 2 if schema == 1 else 22, tzinfo=timezone.utc)

    class RegistryHandler(SimpleHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/api/registry/freshness":
                return super().do_GET()
            nonce = self.headers["X-QRed-Nonce"]
            assert re.fullmatch("[a-f0-9]{64}", nonce)
            assert not self.headers.get("Referer") and not self.headers.get("Cookie")
            challenges.append(nonce)
            self.send_response(200)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({
                "nonce": nonce, "checkedAt": int(clock.timestamp() * 1000),
                "sha256": hashlib.sha256((site / "registry/issuers.jws").read_bytes()).hexdigest(),
            }).encode())

    handler = partial(RegistryHandler, directory=str(site))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", site, schema, clock, challenges
        finally:
            server.shutdown()
            thread.join()


def test_signed_issuer_sync_survives_offline_reload_and_flags_changed_print(browser, registry_site):
    origin, site, schema, clock, challenges = registry_site
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True)
    try:
        guard = OfflineNetworkGuard(context, origin, build=site)
        if schema >= 2:
            guard.public_paths.add("/api/registry/freshness")
        page = context.new_page()
        page.clock.set_fixed_time(clock)
        # Sync and offline preparation must work on the first visit, before file selection.
        with page.expect_response(origin + "/registry/issuers.jws") as sync:
            page.goto(origin, wait_until="networkidle")
        assert sync.value.ok and sync.value.body() == (site / "registry/issuers.jws").read_bytes()
        header = sync.value.body().split(b".", 1)[0]
        assert json.loads(base64.urlsafe_b64decode(header + b"=="))["alg"] == "ML-DSA-65"
        wait_for_offline_resources(page)
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True)
        page.get_by_role("button", name="QRed home").click()

        for year in (2023, 2022):
            if year == 2022:
                guard.allow_resources()
                context.set_offline(True)
                page.reload(wait_until="networkidle")
            # The first check runs with navigator.onLine true, so attempted
            # lookups masked by an offline-only fast path are caught too.
            guard.block(offline=year == 2022)
            assert page.evaluate("navigator.onLine") == (year == 2023)
            result = _open_file(page, _certificate(source, year, pdf=False))
            historical = schema >= 2 and year == 2022
            expect(result.get_by_text("Utopia Hospital")).to_be_visible(timeout=20000)
            if historical:
                expect(result.get_by_text("Issuer recognized in saved list", exact=True)).to_be_visible()
                expect(result.get_by_text("According to the saved list, this key was authorized", exact=False)).to_be_visible()
                expect(result.get_by_text("Later changes may be missing.")).to_be_visible()
                expect(result.get_by_text("List checked").locator("time")).to_have_attribute(
                    "datetime", "2026-12-22T00:00:00.000Z")
                expect(result.locator(".birth-issuer")).to_have_attribute("data-current", "false")
                expect(result.get_by_text("Authorized to issue birth certificates.")).to_have_count(0)
            else:
                expect(result.get_by_text("Issuer recognized", exact=True)).to_be_visible()
                expect(result.get_by_text("Authorized to issue birth certificates.")).to_be_visible()
                if schema >= 2:
                    expect(result.get_by_text("List checked", exact=False)).to_be_visible()
            expect(result.get_by_text("Signature matches the key in this barcode.")).to_be_visible()
            expect(result.get_by_text("Revocation status unavailable")).to_be_visible()
            updated = result.get_by_text("Issuer list updated")
            expect(updated).to_contain_text("saved copy" if historical else "current")
            expect(updated.locator("time")).to_have_attribute("datetime", "2026-12-01T00:00:00Z")
            if year == 2023:
                expect(result.locator(".birth-field[data-status=match]")).to_have_count(11, timeout=30000)
                expect(result.locator(".review-reading")).to_have_count(0)
                expect(result.locator(".birth-match")).to_be_visible()
                expect(result.get_by_text("Issuer recognized", exact=True)).to_be_in_viewport()
                expect(result.get_by_role("button", name="Check another document")).to_be_in_viewport(ratio=1)
                if schema >= 2:
                    # A clock rollback in a still-open review must withdraw the
                    # live decision without sending any request about the page.
                    page.clock.set_fixed_time(datetime(2026, 12, 15, tzinfo=timezone.utc))
                    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
                    expect(result.get_by_text("Issuer recognized in saved list", exact=True)).to_be_visible()
                    expect(result.get_by_text("Authorized to issue birth certificates.")).to_have_count(0)
                    expect(updated).to_contain_text("saved copy")
                    expect(result.get_by_text("List checked")).to_have_count(0)
                    page.clock.set_fixed_time(datetime(2027, 6, 22, tzinfo=timezone.utc))
                    expect(result.get_by_text("Signature matches the key in this barcode.")).to_be_visible()
            else:
                # A trusted issuer and unchanged QR must still leave changed
                # paper pixels to independent OCR and human review.
                reading = result.locator(".photo-differences .review-reading")
                _assert_changed_digit(reading.locator(".review-reference .review-text, .birth-observed .review-text"))
                reading.get_by_role("button", name="Difference found", exact=True).click()
                expect(result.locator(".review-summary")).to_contain_text("1 different")
            _finish(page)
            page.wait_for_load_state("networkidle")
            guard.assert_quiet()
            assert len(challenges) == (1 if schema >= 2 else 0)

        # Exercise a fresh online challenge only after proving first-visit offline reuse.
        guard.allow_resources()
        page.clock.set_fixed_time(clock)
        page.reload(wait_until="networkidle")
        assert len(challenges) == len(set(challenges)) == (2 if schema >= 2 else 0)
        guard.assert_quiet()
    finally:
        context.close()


def test_pdf417_birth_certificate_uses_existing_review_offline(offline_page):
    source = fixture_path("w3c-pdf417", "birth.png")
    result = _signed_credential(offline_page, _certificate(source, 2022, pdf=True, stacked=True))
    reading = result.locator(".review-reading")
    expect(reading).to_contain_text("2023-10-05", timeout=30000)
    expect(reading).to_contain_text("2022-10-05")


def test_pdf417_license_separates_coverage_and_compares_card_front_offline(offline_page):
    result = _open_file(offline_page, fixture_path("w3c-pdf417", "license.png"))
    expect(result.get_by_role("heading", name="Driver’s license credential")).to_be_visible(timeout=30000)
    expect(result).to_contain_text("3 of 25 license fields are signed.")
    expect(result.get_by_text("Given name (DAC) · Signed")).to_be_visible()
    outside = result.locator("details").filter(has_text="Outside signature coverage")
    outside.locator("summary").click()
    expect(outside).to_contain_text("Date of birth (DBB)")
    expect(outside).to_contain_text("04191988")

    def compare_front(name, number_line):
        front = Image.new("RGB", (850, 380), "white")
        draw = ImageDraw.Draw(front)
        font = ImageFont.truetype("DejaVuSans.ttf", 32)
        for i, line in enumerate([f"Given name: {name}", "Family name: SMITH", number_line]):
            draw.text((40, 30 + i * 100), line, fill="black", font=font)
        image = io.BytesIO()
        front.save(image, format="PNG")
        result.get_by_label("Paper document to compare").set_input_files({
            "name": "front.png", "mimeType": "image/png", "buffer": image.getvalue()})

    compare_front("JANE", "License number: F987654321")
    reading = result.locator(".review-reading")
    expect(reading).to_contain_text("JANE", timeout=30000)
    expect(reading).to_contain_text("JOHN")
    expect(reading).not_to_contain_text("04191988")

    # The same printed label must locate a changed digit as well as an exact value.
    compare_front("JOHN", "Licence number: F987654321")
    expect(result.locator(".birth-progress")).to_contain_text("3 of 3 fields matched by OCR", timeout=30000)
    compare_front("JOHN", "Licence number: F987654322")
    expect(reading.locator("mark")).to_have_text(["1", "2"], timeout=30000)
    expect(result.locator(".birth-observed")).to_contain_text("F987654322")


def test_unsigned_pdf417_compares_front_pixels_without_authenticating_issuer(offline_page):
    page = offline_page
    result = _open_file(page, fixture_path("w3c-pdf417", "license-unsigned.png"))
    expect(result.get_by_text("License barcode read")).to_be_visible(timeout=30000)
    expect(result).to_contain_text("No supported digital signature")
    expect(result).not_to_contain_text("SMITH")
    expect(result.locator(".birth-progress")).to_have_count(0)

    def front(year, scale=1):
        image = Image.new("RGB", (850 * scale, 520 * scale), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.truetype("DejaVuSans.ttf", 32 * scale)
        for index, line in enumerate(["Given name: JOHN", "Family name: SMITH",
                                      f"DOB: 04/19/{year}", "Licence number: F987654321"]):
            draw.text((40 * scale, (30 + index * 110) * scale), line, fill="black", font=font)
        png = io.BytesIO()
        image.save(png, format="PNG")
        return png.getvalue()

    # A clean match on every visible field must still leave issuer authenticity unverified.
    result.get_by_label("Card front to compare").set_input_files({
        "name": "front.png", "mimeType": "image/png", "buffer": front(1988)})
    summary = result.get_by_role("region", name="Review summary")
    expect(result.locator(".birth-progress")).to_be_visible(timeout=30000)
    expect(summary).to_contain_text("4 of 4 fields matched by OCR")
    expect(summary).to_contain_text("Document consistency · Fields match")
    expect(summary.locator('[data-field="DBB"]')).to_contain_text("04191988")
    expect(summary).to_contain_text("Issuer authenticity · Unverified")
    expect(result).not_to_contain_text("Signed fields")
    result.get_by_role("button", name="Remove front").click()
    expect(result).not_to_contain_text("SMITH")
    expect(summary).to_have_count(0)

    # The preview is blank. Only the native still contains the changed year.
    page.evaluate("""async url => {
        const image = new Image(); image.src = url; await image.decode();
        window.__syntheticNativePhoto = image;
        navigator.mediaDevices.enumerateDevices = async () => [];
        navigator.mediaDevices.getUserMedia = async () => {
            const frame = document.createElement('canvas');
            frame.width = 720; frame.height = 960;
            const timer = setInterval(() => frame.getContext('2d').fillRect(0, 0, 720, 960), 100);
            const stream = frame.captureStream(10);
            window.__frontTrack = stream.getVideoTracks()[0];
            window.__frontTimer = timer;
            return stream;
        };
    }""", "data:image/png;base64," + base64.b64encode(front(1989, scale=4)).decode())
    page.evaluate(NATIVE_PHOTO_CAMERA_SCRIPT)
    result.get_by_role("button", name="Compare with front of card").click()
    camera = page.get_by_role("dialog", name="Photograph front of card")
    expect(camera).not_to_contain_text("signed reference")
    camera.get_by_role("button", name="Capture now").click()
    expect(camera).to_have_count(0, timeout=15000)
    assert page.evaluate("() => { clearInterval(window.__frontTimer); return window.__frontTrack.readyState; }") == "ended"
    reading = result.locator(".review-reading")
    expect(reading).to_contain_text("Date of birth", timeout=30000)
    expect(reading).to_contain_text("Barcode value")
    expect(reading).to_contain_text("04/19/1988")
    expect(reading).to_contain_text("Front reading")
    expect(reading).to_contain_text("04/19/1989")
    expect(reading.locator("mark")).to_have_text(["8", "9"])
    expect(reading).not_to_contain_text("Signed value")
    reading.get_by_text("Difference found").click()
    expect(summary).to_contain_text("Document consistency · Differences found")
    expect(summary).to_contain_text("Issuer authenticity · Unverified")


def _paper_with_qr(source, lines, *, font_size=36):
    image = Image.new("RGB", (900, 1200), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("DejaVuSans.ttf", font_size)
    for index, text in enumerate(lines):
        draw.text((48, 40 + index * 85), text, font=font, fill="black")
    with Image.open(source) as qr:
        image.paste(qr, (900 - qr.width - 24, 1200 - qr.height - 24))
    data = io.BytesIO()
    image.save(data, format="PNG")
    return {"name": "page.png", "mimeType": "image/png", "buffer": data.getvalue()}


def test_v1rc4_birth_fields_compare_against_print_offline(offline_page):
    qr = subprocess.run(["node", "--input-type=module", "-e", """
        import QRCode from "qrcode";
        import { disposableKey, signDocument } from "./src/vc/testSupport/barcode.js";
        const data = await signDocument(disposableKey(), {
          "@context": ["https://www.w3.org/ns/credentials/v2", "https://w3id.org/vital-records/v1rc4"],
          type: ["VerifiableCredential", "BirthCertificateCredential"],
          issuer: "https://hospital.example/issuer", validFrom: "2026-01-01T00:00:00Z",
          credentialSubject: { type: "BirthCertificate", certificateNumber: "1234567",
            registrationDate: "2023-10-06T08:30:00Z", certificationDate: "2023-10-07T14:00:00Z",
            newborn: { type: "Newborn", name: "Tim Doe", birthDate: "2023-10-05T14:29:00Z", sex: "Male" } },
        }, { type: "DataIntegrityProof", cryptosuite: "ecdsa-rdfc-2019",
          proofPurpose: "assertionMethod", created: "2026-01-01T00:00:00Z" });
        process.stdout.write(await QRCode.toBuffer([{ data, mode: "alphanumeric" }],
          { errorCorrectionLevel: "L", scale: 5 }));
    """], cwd=ROOT / "frontend", stdout=subprocess.PIPE, check=True).stdout
    for number, status in [("1234567", "match"), ("1234562", "different")]:
        paper = _paper_with_qr(io.BytesIO(qr), [
            "Name: Tim Doe", "Date of birth: 2023-10-05", "Sex: Male", f"Certificate number: {number}",
            "Registration date: 2023-10-06", "Certification date: 2023-10-07",
        ])
        result = _signed_credential(offline_page, paper)
        expect(result.locator(".birth-field[data-field=certificateNumber]")).to_have_attribute(
            "data-status", status, timeout=30000)
        expect(result.locator(".birth-field[data-status=match]")).to_have_count(6 if status == "match" else 5)
        if status == "match":
            result.get_by_role("button", name="Check another document").click()
        else:
            reading = result.locator(".review-reading")
            expect(reading).to_contain_text("1234567")
            expect(reading).to_contain_text("1234562")


@pytest.mark.parametrize("suffix", ["Junior", "III"])
def test_birth_record_checks_printed_parent_surnames_and_indicators_offline(offline_page, suffix):
    qr = subprocess.run(["node", "--input-type=module", "-e", """
        import QRCode from "qrcode";
        import { barcode } from "./src/vc/testSupport/barcode.js";
        import { birthRecord, signRecord } from "./src/vc/testSupport/birthRecord.js";
        const subject = birthRecord();
        subject.newborn.nameSuffix = process.argv[1];
        const data = await barcode(await signRecord(subject));
        process.stdout.write(await QRCode.toBuffer([{ data, mode: "alphanumeric" }],
          { errorCorrectionLevel: "M", scale: 6 }));
    """, suffix], cwd=ROOT / "frontend", stdout=subprocess.PIPE, check=True).stdout

    def paper(edited):
        image = Image.new("RGB", (1500, 1780), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.truetype("DejaVuSans.ttf", 34)
        lines = [
            "Certificate number: 001234567", "Issuing state: Oregon", "City of birth: Olympia",
            "County of birth: Thurston", "State of birth: Washington", "Date of birth: 2023-10-05",
            "Sex: Male", "Child first name: Riley", "Child middle name: Lee", "Child last name: Green",
            f"Child suffix: {suffix}", "Parent 1 label: Parent", "Parent 2 label: Father",
            "Parent 1 current last name: Green", "Parent 1 last name at birth: Stone",
            "Parent 1 maiden name: White" if edited else "Parent 1 maiden name: Smith",
            "Parent 1 first name: Robin", "Parent 1 middle name: Jean", "Parent 1 birth state: Ohio",
            "Parent 2 current last name: Gray", "Parent 2 last name at birth: Brown",
            "Parent 2 maiden name: Smith" if edited else "Parent 2 maiden name: White",
            "Parent 2 first name: Alex", "Parent 2 middle name: James", "Parent 2 birth country: Canada",
            "Filing date: 2023-10-06", "Deceased: Yes" if edited else "Deceased: No",
            "Amended: No" if edited else "Amended: Yes",
        ]
        for index, line in enumerate(lines):
            draw.text((40, 30 + index * 61), line, font=font, fill="black")
        with Image.open(io.BytesIO(qr)) as symbol:
            image.paste(symbol, (image.width - symbol.width - 36, image.height - symbol.height - 36))
        png = io.BytesIO()
        image.save(png, "PNG")
        return {"name": "birth-record.png", "mimeType": "image/png", "buffer": png.getvalue()}

    for edited in (False, True):
        result = _signed_credential(offline_page, paper(edited))
        panel = result.get_by_label("Signed birth record")
        expect(panel).to_contain_text("24 of 24 record items included")
        expect(panel).to_contain_text("Deceased · No")
        expect(panel).to_contain_text("Amended · Yes")
        expect(result.locator(".birth-field")).to_have_count(28, timeout=30000)
        if suffix == "III":
            expect(result.locator(".birth-field[data-field=nameSuffix]")).to_have_attribute("data-status", "uncertain")
            expect(result.locator(".birth-field[data-status=match]")).to_have_count(27)
            expect(result.locator(".review-reading")).to_contain_text("III")
            return
        for field in ["deceased", "amended", "p1MaidenName", "p2MaidenName"]:
            expect(result.locator(f".birth-field[data-field={field}]")).to_have_attribute(
                "data-status", "different" if edited else "match")
        expect(result.locator(".birth-field[data-status=match]")).to_have_count(24 if edited else 28)
        if not edited:
            result.get_by_role("button", name="Check another document").click()


def _permit_qr(subject=None):
    return subprocess.run(["node", "--input-type=module", "-e", """
        import QRCode from "qrcode";
        import { paperBarcode } from "./src/vc/testSupport/barcode.js";
        const subject = JSON.parse(process.argv[1]);
        const terms = subject && Object.fromEntries(Object.keys(subject).map(name => [name, "https://example.org/" + name]));
        const data = subject ? await paperBarcode(undefined, subject, terms) : await paperBarcode();
        const code = [{ data, mode: "alphanumeric" }];
        process.stdout.write(await QRCode.toBuffer(code, { errorCorrectionLevel: "L", scale: 5 }));
    """, json.dumps(subject)], cwd=ROOT / "frontend", stdout=subprocess.PIPE, check=True).stdout


def test_new_credential_uses_generic_and_vocabulary_labels_offline(offline_page):
    page = offline_page
    qr = _permit_qr()
    for label, value in [("Family Name", "Doe"), ("Surname", "Poe")]:
        paper = _paper_with_qr(io.BytesIO(qr), ["Permit Code: A123", f"{label}: {value}", "Witness: Doe"])
        result = _signed_credential(page, paper)
        expect(result).not_to_contain_text("birth certificate")
        permit = result.locator(".birth-field").filter(has_text="permitCode")
        expect(permit).to_have_attribute("data-status", "match", timeout=30000)
        surname = result.locator(".birth-field").filter(has_text="familyName")
        if value == "Doe":
            expect(surname).to_have_attribute("data-status", "match")
            result.get_by_role("button", name="Check another document").click()
        else:
            expect(surname).to_have_attribute("data-status", "different")
            reading = result.locator(".review-reading")
            expect(reading).to_contain_text("Doe")
            expect(reading).to_contain_text("Poe")
            expect(reading.get_by_role("img", name="Magnified photo difference")).to_be_visible()


def test_offline_review_checks_print_beyond_the_first_32_signed_fields(offline_page):
    subject = {f"item{i}": f"R{i}" for i in range(32)}
    qr = _permit_qr({**subject, "zoneCode": "A123"})
    for value, status in [("A123", "match"), ("A124", "different")]:
        paper = _paper_with_qr(io.BytesIO(qr), [f"Zone Code: {value}", "Witness: A123"], font_size=46)
        result = _signed_credential(offline_page, paper)
        fields = result.locator(".birth-field")
        expect(fields).to_have_count(33, timeout=30000)
        expect(fields.last).to_contain_text("zoneCode")
        expect(fields.last).to_have_attribute("data-status", status)
        if status == "different":
            reading = result.locator(".review-reading")
            expect(reading).to_contain_text("A123")
            expect(reading).to_contain_text("A124")
        _finish(offline_page)


def test_repeated_names_follow_the_birth_certificate_sections_offline(offline_page):
    page = offline_page
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    paper = _paper_with_qr(source, [
        "Child information", "Name: Tim Doe", "Mother information", "Name: Jane Doe",
        "Father information", "Name: Jack Doe", "Witness: John Doe",
    ])
    result = _signed_credential(page, paper)
    for field, status in [("name", "match"), ("parent0", "match"), ("parent1", "different")]:
        expect(result.locator(f".birth-field[data-field={field}]")).to_have_attribute("data-status", status, timeout=30000)


def test_status_lists_restore_offline_without_a_request_for_the_scanned_credential(browser):
    fixture = json.loads(subprocess.run(["node", "--input-type=module", "-e", """
        import QRCode from "qrcode";
        import { barcode, disposableKey } from "./src/vc/testSupport/barcode.js";
        import { certificate, signedList, statusEntry } from "./src/vc/testSupport/status.js";
        const signer = disposableKey(), purposes = ["revocation", "suspension", "refresh"];
        const bytes = new Uint8Array(16384);
        bytes[1] = 128;
        const lists = await Promise.all(purposes.map(p => signedList(signer, p, { bytes })));
        const signed = await certificate(signer, purposes.map(p => statusEntry(p)));
        const png = async () => (await QRCode.toBuffer([{ data: await barcode(signed), mode: "alphanumeric" }],
          { errorCorrectionLevel: "L", scale: 5 })).toString("base64");
        const original = await png();
        signed.credentialStatus[0].statusListIndex = "9";
        console.log(JSON.stringify({ lists, original, altered: await png() }));
    """], cwd=ROOT / "frontend", stdout=subprocess.PIPE, check=True).stdout)
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        requests = []
        page.on("request", lambda request: requests.append(request) if "/registry/status/" in request.url else None)
        page.goto(BASE_URL, wait_until="networkidle")
        mirrors = json.loads((ROOT / "frontend/src/registry/statusMirrors.json").read_text())
        assert [item.url for item in requests] == [BASE_URL.rstrip("/") + item["path"] for item in mirrors]
        for request in requests:
            assert request.method == "GET" and request.post_data is None
            assert not {"referer", "cookie", "authorization"}.intersection(request.all_headers())
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        page.get_by_role("button", name="About QRed").click()
        sources = page.locator("details").filter(has_text="W3C credential status lists")
        sources.locator("summary").click()
        expect(sources.get_by_role("checkbox")).to_have_count(0)
        expect(sources.get_by_role("button", name="Refresh status lists")).to_be_visible()
        expect(sources).to_contain_text("California DMV · series 1, list 39")
        for i, item in enumerate(fixture["lists"], 1):
            sources.get_by_label("Save a signed status list").set_input_files({
                "name": "status.json", "mimeType": "application/json", "buffer": json.dumps(item).encode()})
            expect(sources.get_by_role("button", name="Forget list")).to_have_count(i, timeout=10000)
        guard.assert_quiet()
        guard.allow_resources()
        context.set_offline(True)
        page.goto(BASE_URL, wait_until="networkidle")
        guard.block()

        def scan(key):
            return _open_file(page, {"name": "test.png", "mimeType": "image/png",
                                    "buffer": base64.b64decode(fixture[key])})

        result = scan("original")
        expect(result).to_contain_text("Credential revoked.", timeout=20000)
        expect(result).to_contain_text("Credential suspended.")
        expect(result).to_contain_text("Newer version issued.")
        expect(result).to_contain_text("Issuer authority unconfirmed")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expiry = datetime.fromisoformat(fixture["lists"][-1]["validUntil"])
        page.clock.set_fixed_time(expiry)
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(result).to_contain_text("Revocation list out of date.")
        expect(result).to_contain_text("Suspension list out of date.")
        expect(result).to_contain_text("Update list out of date.")
        expect(result).not_to_contain_text("Newer version issued.")
        _finish(page)
        result = scan("altered")
        expect(result).to_contain_text("Signature check failed", timeout=20000)
        expect(result).not_to_contain_text("Credential revoked.")
        expect(result).not_to_contain_text("Avery Example")
        _finish(page)
        page.get_by_role("button", name="About QRed").click()
        sources.locator("summary").click()
        sources.get_by_role("button", name="Forget list").first.click()
        expect(sources.get_by_role("button", name="Forget list")).to_have_count(2)
        guard.assert_quiet()
    finally:
        context.close()


def test_aamva_signed_barcode_uses_local_certificates_and_reviews_only_signed_front_fields(offline_page):
    page = offline_page
    page.clock.set_fixed_time(datetime(2026, 12, 15, tzinfo=timezone.utc))
    fixture = json.loads(fixture_path("w3c-pdf417", "aamva12.json").read_text())
    certs = [{"name": name + ".der", "mimeType": "application/pkix-cert",
              "buffer": base64.b64decode(fixture[name])} for name in ("root", "signer")]

    def check(symbol):
        result = _open_file(page, {"name": "test.png", "mimeType": "image/png",
                                   "buffer": base64.b64decode(fixture[symbol])})
        expect(result).to_contain_text("AAMVA signature unchecked", timeout=20000)
        expect(result).not_to_contain_text("JOHN")
        result.get_by_label("Check with two public certificates").set_input_files(certs)
        return result

    altered = check("altered")
    expect(altered).to_contain_text("Certificate or signature check failed")
    expect(altered).not_to_contain_text("SMYTH")
    expect(altered.get_by_label("Paper document to compare")).to_have_count(0)
    _finish(page)
    result = check("original")
    expect(result).to_contain_text("Issuer authority unconfirmed")
    expect(result).to_contain_text("You supplied the root and signer")
    expect(result).to_contain_text("Test certificate or example key")
    expect(result).to_contain_text("Individual license revocation status unavailable")
    expect(result).to_contain_text("4 of 5 license fields are signed")
    result.get_by_text("Outside signature coverage (1)").click()
    expect(result).to_contain_text("Document discriminator (DCF)")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    def compare(number):
        front = Image.new("RGB", (850, 480), "white")
        draw = ImageDraw.Draw(front)
        font = ImageFont.truetype("DejaVuSans.ttf", 32)
        for index, line in enumerate(["Given name: JOHN", "Family name: SMITH",
                                      "Licence number: " + number, "Document discriminator: EDIT"]):
            draw.text((40, 30 + index * 100), line, fill="black", font=font)
        image = io.BytesIO()
        front.save(image, format="PNG")
        result.get_by_label("Paper document to compare").set_input_files({
            "name": "front.png", "mimeType": "image/png", "buffer": image.getvalue()})

    compare("F987654321")
    expect(result.locator(".birth-progress")).to_contain_text("3 of 3 fields matched by OCR", timeout=30000)
    compare("F987654322")
    expect(result.locator(".review-reading mark")).to_have_text(["1", "2"], timeout=30000)
    _finish(page)
    assert not page.evaluate("""() => Object.values(localStorage).some(value =>
        value.includes('F987654321') || value.includes('US-XX'))""")


def test_printed_key_check_is_offline_and_never_enrolls_a_candidate(offline_page):
    page = offline_page
    fixture = json.loads(fixture_path("w3c-pdf417", "key-check.json").read_text())
    cards = [{"name": "sample.png", "mimeType": "image/png",
              "buffer": base64.b64decode(data)} for data in fixture["cards"]]
    panel = page.locator("details").filter(has_text="Check a printed license signing key")

    def open_check():
        page.get_by_role("button", name="About QRed").click()
        panel.locator("summary").click()
        expect(panel).to_contain_text("0 of 3 cards checked")

    def submit(index):
        panel.get_by_label(f"Choose card {index + 1} barcode photo").set_input_files(cards[index])
        if index < 2:
            expect(panel).to_contain_text(f"{index + 1} of 3 cards checked", timeout=20000)
            expect(panel).not_to_contain_text(fixture["point"])
        expect(panel).not_to_contain_text("DEMO000")
        expect(panel).not_to_contain_text("FICTIONAL")

    open_check()
    submit(0)
    panel.get_by_label("Choose card 2 barcode photo").set_input_files(cards[0])
    expect(panel).to_contain_text("Could not confirm one key", timeout=20000)
    expect(panel).to_contain_text("0 of 3 cards checked")
    panel.get_by_label("Independent SHA-256 fingerprint").fill("00" * 32)
    for i in range(3):
        submit(i)
    expect(panel).to_contain_text("fingerprint did not match", timeout=20000)
    expect(panel).not_to_contain_text(fixture["point"])
    panel.get_by_label("Independent SHA-256 fingerprint").fill(fixture["digest"])
    for i in range(3):
        submit(i)
    expect(panel).to_contain_text("Three signatures match one key. Issuer authority unconfirmed.", timeout=20000)
    expect(panel).to_contain_text("fingerprint matches the value you supplied")
    expect(panel).to_contain_text(fixture["point"])
    expect(panel).to_contain_text(fixture["digest"])
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not page.evaluate("""args => [...Object.values(localStorage), ...Object.values(sessionStorage)]
        .some(value => args.some(term => value.includes(term)))""", ["DEMO000", fixture["point"], fixture["digest"]])
    page.get_by_role("button", name="QRed home").click()
    open_check()
    expect(panel).not_to_contain_text(fixture["point"])
    submit(0)
    panel.locator("summary").click()
    expect(panel.get_by_label("Choose card 2 barcode photo")).to_have_count(0)
    panel.locator("summary").click()
    expect(panel).to_contain_text("0 of 3 cards checked")
    submit(0)
    panel.get_by_role("button", name="Clear key check").click()
    expect(panel).to_contain_text("0 of 3 cards checked")
    page.get_by_role("button", name="QRed home").click()
    result = _open_file(page, cards[0])
    expect(result).to_contain_text("does not match the saved barcode key", timeout=20000)
    expect(result).not_to_contain_text("DEMO000")
    _finish(page)


def test_status_mirror_request_during_reconnect_respects_network_guard(browser, monkeypatch):
    with browser.new_context() as context:
        page = context.new_page()
        guard = OfflineNetworkGuard(page.context)
        page.goto(BASE_URL + "/privacy.html", wait_until="networkidle")
        mirrors = json.loads((ROOT / "frontend/src/registry/statusMirrors.json").read_text())
        path = mirrors[0]["path"]

        def request(url):
            return page.evaluate("url => fetch(url).then(() => true, () => false)", url)

        guard.block()
        set_offline = page.context.set_offline

        # An online event can start a mirror refresh before Playwright returns from set_offline.
        def reconnect(offline):
            set_offline(offline)
            assert request(path)

        with monkeypatch.context() as patch:
            patch.setattr(page.context, "set_offline", reconnect)
            guard.allow_resources()
        guard.assert_quiet()
        guard.block(offline=False)
        assert not request(path)
        guard.allow_resources()
        assert not request(path + "?probe=unexpected")
        assert guard.attempts == ["GET " + BASE_URL + path + suffix for suffix in ("", "?probe=unexpected")]

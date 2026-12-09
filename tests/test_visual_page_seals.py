"""Synthetic image/blank pages: real browser sealing, printed QR recovery,
reconstruction on both verifier routes, and offline visual comparison.
No uploaded or personal document is decoded by these tests.
"""
import base64
import io
import os
import subprocess

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect
from browser_helpers import continue_to_page_review, choose_layout, start_camera, browse_files, show_seal_details, show_file_inputs, prepare_text_for_offline, OfflineNetworkGuard, stamp_and_save, wait_for_offline_resources, NATIVE_PHOTO_CAMERA_SCRIPT, observe_document_scan_requests
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

from fixture_support import DEMO_PUBLIC_KEY as PUBLIC_KEY, DEMO_PRIVATE_KEY as PRIVATE_KEY


def synthetic_page(blank=False):
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=(612, 792))
    if not blank:
        image = Image.new("RGB", (600, 760), "white")
        draw = ImageDraw.Draw(image)
        for x in range(40, 560):
            shade = round(230 * (x - 40) / 520)
            draw.line((x, 70, x, 350), fill=(shade, shade, shade), width=1)
        draw.ellipse((100, 410, 280, 600), fill="black")
        draw.polygon([(360, 410), (540, 600), (340, 600)], fill=(120, 120, 120))
        pdf.drawImage(ImageReader(image), 30, 40, 552, 712)
    pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def seal(page, pdf_bytes, destination):
    _, result = stamp_and_save(page, {
        "name": "synthetic-page.pdf", "mimeType": "application/pdf", "buffer": pdf_bytes,
    }, destination)
    return result


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
def test_scan_seal_sheet_then_compare_unmarked_originals(browser, tmp_path, path):
    """A whole sheet collects two references. An edited second original must differ."""
    def invoice(amount):
        stream = io.BytesIO()
        doc = canvas.Canvas(stream, pagesize=(612, 792))
        for title, line in [("Invoice", "Invoice number 4832"), ("Payment", "Approved total " + amount)]:
            doc.setFont("Helvetica", 24)
            doc.drawString(60, 700, title)
            doc.drawString(60, 630, line)
            doc.showPage()
        doc.save()
        return stream.getvalue()

    def photo(pdf, number, name):
        prefix = tmp_path / name
        subprocess.run(["pdftoppm", "-f", str(number), "-l", str(number), "-r", "240",
                        "-png", "-singlefile", str(pdf), str(prefix)], check=True)
        return prefix.with_suffix(".png")

    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844})
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base, wait_until="networkidle")
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
        choose_layout(page, "seal-sheets")
        output = tmp_path / "sealed.pdf"
        seal(page, invoice("123.45"), output)
        expect(page.locator("#stamp-result")).to_contain_text("Appended 1 seal sheet")
        changed = tmp_path / "changed.pdf"
        changed.write_bytes(invoice("923.45"))
        page.goto(base + path, wait_until="networkidle")
        wait_for_offline_resources(page, photo=True)
        prepare_text_for_offline(page)
        guard.block()
        show_file_inputs(page)
        picker = page.locator("#qr-image" if path == "/" else "#pagePhotoInput")
        picker.set_input_files(photo(output, 3, "sheet"))
        page.get_by_label("Open issuer public key file", exact=True).set_input_files({
            "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode()})
        continue_to_page_review(page)
        checks = page.get_by_role("navigation", name="Page checks")
        expect(checks.get_by_role("button")).to_have_count(2, timeout=30000)
        expect(checks.get_by_text("Printed text not checked", exact=False)).to_have_count(2)
        for number, source, expected in [(2, changed, "Review needed"), (1, output, "Recognized text matches")]:
            checks.get_by_role("button", name=f"Page {number} of 2", exact=False).click()
            page.get_by_role("button", name=f"Photograph original page {number}", exact=True).click()
            page.get_by_role("dialog").get_by_label("Choose a high-resolution page photo").set_input_files(
                photo(source, number, f"original-{number}"))
            expect(checks.get_by_role("button", name=f"Page {number} of 2", exact=False)).to_contain_text(expected, timeout=60000)
            review = page.get_by_role("region", name=f"Review Page {number} of 2", exact=True)
            if number == 2:
                # An unrelated OCR warning must not stand in for detecting the
                # edited value, or a page-routing mistake can pass this test.
                queue = review.locator(".photo-differences")
                total = int(queue.get_attribute("data-count"))
                found_amount = False
                for index in range(total):
                    expect(review.locator(".photo-finding-heading")).to_have_text(
                        f"Reading {index + 1} of {total}")
                    card = queue.locator(":scope > ol > li")
                    wording = review.locator(".review-machine-reading .review-wording").all_text_contents()
                    if any(text.startswith("Flagged sealed text:") and "123.45" in text for text in wording) and any(
                        text.startswith("Photo reading:") and "923.45" in text for text in wording
                    ):
                        expect(card.get_by_role("img", name="Magnified photo difference")).to_be_visible()
                        thumbnail = card.get_by_role("img", name="Page thumbnail showing text location")
                        expect(thumbnail).to_be_visible()
                        locations = thumbnail.locator(".difference-location-mark").evaluate_all("""elements => elements.map(mark => {
                            const page = mark.closest('svg').viewBox.baseVal;
                            const value = name => Number(mark.getAttribute(name));
                            return {x: value('x') / page.width, y: value('y') / page.height,
                                width: value('width') / page.width, height: value('height') / page.height};
                        })""")
                        # The amount belongs to the second text row, about a
                        # fifth of the way down this unscaled original page.
                        assert any(.08 < box["x"] < .8 and .15 < box["y"] < .23
                                   and 0 < box["width"] < .75 and 0 < box["height"] < .06
                                   for box in locations), locations
                        found_amount = True
                        break
                    if index + 1 < total:
                        review.get_by_role("button", name="Next reading", exact=True).click()
                assert found_amount, "Page 2 must identify the specific 123.45 to 923.45 edit"
            else:
                expect(review.locator(".photo-differences")).to_have_attribute("data-count", "0")
        guard.assert_quiet()
    finally:
        context.close()


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
def test_load_pdf_seals_on_both_verifiers_offline(browser, tmp_path, path):
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=(612, 792))
    for number in (1, 2):
        pdf.drawString(40, 720, f"PDF verification example - page {number} of 2")
        pdf.drawString(40, 690, "Account 123456 | Amount 50.00")
        pdf.showPage()
    pdf.save()
    source = {"name": "unsealed.pdf", "mimeType": "application/pdf", "buffer": buffer.getvalue()}
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932})
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.add_init_script("window.__qredTestMode = true")
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base + "/", wait_until="networkidle")
        wait_for_offline_resources(page)
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
        expect(page.locator(".seal-layout-summary strong")).to_have_text("Watermarks")
        stamped = tmp_path / "pdf-input-sealed.pdf"
        seal(page, buffer.getvalue(), stamped)
        expect(page.locator("#stamp-result")).not_to_contain_text("Clear footer added")
        page.goto(base + path, wait_until="networkidle")
        show_file_inputs(page)
        picker = page.get_by_label("Open PDF to verify", exact=True)
        status = page.locator(
            '.verification-card > div > [role="status"][aria-live="polite"]'
            if path == "/" else '.pdf-seal-input > [role="status"]')
        picker.set_input_files(source)
        expect(status).to_contain_text("No readable seal on PDF page(s): 1, 2.", timeout=90000)
        expect(status).to_be_visible()
        picker.set_input_files(stamped)
        expect(status).to_have_text("Found 2 QRed seals across 2 of 2 PDF pages.", timeout=90000)
        expect(status).to_be_visible()
        page.get_by_label("Open issuer public key file", exact=True).set_input_files({
            "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
        })
        results = page.locator(".verification-card .verification-result" if path == "/" else "#resultContent .verification-result")
        expect(results).to_have_count(2)
        for index in range(2):
            expect(results.nth(index)).to_contain_text("Seal authenticated", timeout=30000)
            expect(results.nth(index)).to_contain_text(f"PDF verification example - page {index + 1} of 2")
        wait_for_offline_resources(page, pdf=True)
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(status).to_have_count(0)
        prepare_text_for_offline(page)
        guard.block()
        picker.set_input_files(stamped)
        exact = page.get_by_role("region", name="PDF file verification", exact=True)
        expect(exact).to_have_attribute("data-status", "matched", timeout=90000)
        expect(status).to_have_count(0)
        expect(exact.get_by_role("group", name="PDF pages", exact=True)).to_contain_text("of 2")
        expect(exact).not_to_contain_text("Original pages")
        expect(results).to_have_count(2)
        for index in range(2):
            expect(results.nth(index)).to_contain_text("Seal authenticated", timeout=30000)
        progress = page.locator(".verification-card .collection-progress" if path == "/" else "#resultMeta .collection-progress")
        expect(progress).to_have_text("All 2 pages collected.")
        guard.assert_quiet()
        picker.set_input_files({"name": "broken.pdf", "mimeType": "application/pdf", "buffer": b"not a PDF"})
        expect(status).to_contain_text("Could not read PDF seals:", timeout=30000)
        expect(status).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("logo_location", ["letterhead", "center", "sidebar"])
def test_text_invoice_with_raster_logos_keeps_watermarks(page, tmp_path, logo_location):
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=(612, 792))
    logo = Image.new("RGB", (120, 60), (60, 90, 120))
    ImageDraw.Draw(logo).ellipse((35, 5, 85, 55), fill=(180, 210, 230))
    logo_box = {"letterhead": (246, 702, 120, 60), "center": (246, 346, 120, 100),
                "sidebar": (454, 150, 140, 470)}[logo_location]
    for number in (1, 2):
        pdf.drawImage(ImageReader(logo), *logo_box)
        pdf.setFont("Helvetica", 12)
        pdf.drawString(40, 650, f"Example invoice - page {number} of 2")
        pdf.drawString(40, 630, "Account: 123456 | Amount: 50.00")
        if number == 1:
            for row in range(12):
                pdf.drawString(40, 580 - row * 18, f"Item {row + 1}: service charge")
        pdf.drawString(40, 70, "Example Lodge | 100 Sample Road")
        pdf.showPage()
    pdf.save()
    page.add_init_script("window.__qredTestMode = true")
    page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000") + "/", wait_until="networkidle")
    page.get_by_role("button", name="Seal PDF").click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
    expect(page.locator(".seal-layout-summary strong")).to_have_text("Watermarks")
    stamped = tmp_path / "invoice-sealed.pdf"
    result = seal(page, buffer.getvalue(), stamped)
    assert result["total_seals"] == 1
    expect(page.locator("#stamp-result")).not_to_contain_text("Clear footer added")
    subprocess.run(["pdftoppm", "-png", "-r", "144", str(stamped), str(tmp_path / "invoice")], check=True, capture_output=True)
    for number in (2, 1):
        printed = tmp_path / f"invoice-{number}.png"
        with Image.open(printed) as image:
            assert image.size == (1224, 1584)  # Original letter size on both pages.
            # The image picker exercises photographed-paper recovery. Give it
            # a visible sheet boundary, as a photo on a contrasting desk has;
            # an edge-cropped PDF export supplies no optical paper boundary.
            photo = Image.new("RGB", (image.width + 80, image.height + 80), (55, 55, 55))
            photo.paste(image.convert("RGB"), (40, 40))
        photo.save(printed)
        show_file_inputs(page)
        page.get_by_label("Choose QR image", exact=True).set_input_files(printed)
        if number == 2:
            page.get_by_label("Open issuer public key file", exact=True).set_input_files({
                "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
            })
            show_seal_details(page)
            expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=30000)
    expect(page.locator(".verification-card .collection-progress")).to_have_text("All 2 pages collected.", timeout=30000)
    results = page.locator(".verification-card .verification-result")
    expect(results).to_have_count(2)
    for index in range(2):
        expect(results.nth(index)).to_contain_text(f"Example invoice - page {index + 1} of 2")


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
@pytest.mark.parametrize("blank", [False, True], ids=["image", "blank"])
def test_visual_reference_from_printed_seal_works_offline(browser, tmp_path, path, blank):
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932})
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.add_init_script("window.__qredTestMode = true")
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base + "/", wait_until="networkidle")
        wait_for_offline_resources(page)
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
        choose_layout(page, "automatic")
        stamped = tmp_path / "sealed.pdf"
        result = seal(page, synthetic_page(blank), stamped)
        assert result["total_seals"] == 1
        assert result["evidence"]["blank"] == blank
        assert result["evidence"]["text"] == ""
        expect(page.get_by_text("Clear footer added to page(s) 1", exact=False)).to_be_visible()
        # Each sealing run creates a fresh PDF worker. Wait for the real
        # offline cache to contain it; an earlier download alone isn't enough.
        wait_for_offline_resources(page, pdf=True)
        prepare_text_for_offline(page)
        guard.block()
        again = seal(page, synthetic_page(blank), tmp_path / "offline-sealed.pdf")
        assert again["evidence"] == result["evidence"]
        guard.assert_quiet()
        guard.allow_resources()
        subprocess.run(["pdftoppm", "-png", "-r", "144", "-singlefile", str(stamped), str(tmp_path / "printed")], check=True, capture_output=True)
        printed = Image.open(tmp_path / "printed.png")
        assert printed.size == (1224, 2016)  # Letter plus a clear legal footer.
        footer = printed.crop((0, 1584, 1224, 2016))
        footer.save(tmp_path / "seal.png")
        page.goto(base + path, wait_until="networkidle")
        prepare_text_for_offline(page)
        guard.block()
        if path == "/":
            show_file_inputs(page)
            page.get_by_label("Choose QR image", exact=True).set_input_files(tmp_path / "seal.png")
            page.get_by_label("Open issuer public key file", exact=True).set_input_files({
                "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
            })
            show_seal_details(page)
            expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible()
        else:
            page.locator("#publicKeyFileInput").set_input_files({
                "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
            })
            subprocess.run(["pdftoppm", "-png", "-r", "400", "-singlefile", str(stamped),
                            str(tmp_path / "native-footer-source")], check=True, capture_output=True)
            with Image.open(tmp_path / "native-footer-source.png") as native_page:
                native_footer = native_page.crop((0, 4400, 3400, 5600))
                native_footer.save(tmp_path / "native-footer.png")
            camera_image = "data:image/png;base64," + base64.b64encode((tmp_path / "native-footer.png").read_bytes()).decode()
            page.evaluate("""async url => {
                const image = new Image(); image.src = url; await image.decode();
                window.__syntheticNativePhoto = image;
                const frame = document.createElement('canvas'); frame.width = 1224; frame.height = 432;
                frame.getContext('2d').drawImage(image, 0, 0, frame.width, frame.height);
                const stream = frame.captureStream(15);
                navigator.mediaDevices.getUserMedia = async () => stream;
                navigator.mediaDevices.enumerateDevices = async () => [];
                window.__syntheticCameraFrame = frame;
            }""", camera_image)
            page.evaluate(NATIVE_PHOTO_CAMERA_SCRIPT)
            start_camera(page)
            # A footer-only view has no paper boundary. Its intentional manual
            # capture must still recover the signed visual reference offline.
            page.wait_for_function("document.querySelector('video')?.readyState >= 2")
            page.get_by_role("button", name="Capture now", exact=True).click()
            expect(page.locator("#resultStatus")).to_have_text("Seal authenticated", timeout=30000)
        continue_to_page_review(page)
        reference = page.get_by_role("region", name="Signed page reference", exact=True)
        expect(reference).to_be_visible()
        expect(page.get_by_role("button", name="Load text recognition", exact=True)).to_have_count(0)
        if blank:
            expect(reference).to_contain_text("signer recorded this page as blank")
        else:
            thumbnail = reference.get_by_role("img", name="Signed grayscale visual reference", exact=True)
            expect(thumbnail).to_be_visible()
            values = thumbnail.evaluate("el => Array.from(el.getContext('2d').getImageData(0,0,el.width,el.height).data)")
            assert min(values[::4]) == 0 and max(values[::4]) == 255
        # Render the native photo directly from the synthetic PDF. A larger
        # video frame or enlarged low-resolution export is not photo evidence.
        subprocess.run(["pdftoppm", "-png", "-r", "240", "-singlefile", str(stamped),
                        str(tmp_path / "native-page")], check=True, capture_output=True)
        full_page = "data:image/png;base64," + base64.b64encode((tmp_path / "native-page.png").read_bytes()).decode()
        page.evaluate("""async url => {
            const image = new Image(); image.src = url; await image.decode();
            window.__syntheticNativePhoto = image;
            const frame = document.createElement('canvas'); frame.width = 1224; frame.height = 2016;
            frame.getContext('2d').drawImage(image, 0, 0, frame.width, frame.height);
            navigator.mediaDevices.getUserMedia = async () => frame.captureStream(15);
            navigator.mediaDevices.enumerateDevices = async () => [];
            setInterval(() => frame.getContext('2d').drawImage(image, 0, 0, frame.width, frame.height), 100);
        }""", full_page)
        page.evaluate(NATIVE_PHOTO_CAMERA_SCRIPT)
        observe_document_scan_requests(page)
        reference.get_by_role("button", name="Retake this page for visual review", exact=True).click()
        page.get_by_role("dialog").get_by_role("button", name="Capture now").click()
        photo = reference.get_by_role("img", name="Page photo beside the signed visual reference")
        # The earlier scan contains only the footer; wait for the user's
        # full-page replacement rather than observing the first image.
        # Under CI load PNG decoding/re-encoding can exceed Playwright's
        # default five-second assertion timeout. The exact full-page pixels
        # still have to be present; accepting the QR crop is not sufficient.
        # Seal decoding receives the actual native still. The independent
        # session-retention limit is 6 MP: sqrt(6M / (2040 * 3360)).
        expect(photo).to_have_js_property("naturalWidth", 1909, timeout=30000)
        expect(photo).to_have_js_property("naturalHeight", 3144, timeout=30000)
        decoded = [request for request in page.evaluate("__documentScanRequests")
                   if not request["live"] and not request["prepareReading"]]
        assert len(decoded) == 1
        assert (decoded[0]["width"], decoded[0]["height"]) == (2040, 3360)
        guard.assert_quiet()
        if not blank and path == "/":
            page.screenshot(path=str(tmp_path / "visual-reference-mobile.png"), full_page=True)
    finally:
        context.close()

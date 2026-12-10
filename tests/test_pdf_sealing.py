"""Browser PDF sealing, extraction integrity, multipart documents and resealing."""

import os
import json
import subprocess
from pathlib import Path
from playwright.sync_api import Page, expect
from browser_helpers import continue_to_page_review, show_seal_details, show_file_inputs
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas as rl_canvas
from PIL import Image
from deployment_helpers import (
    DEMO_PRIVATE_KEY,
    DEMO_PUBLIC_KEY,
    _upload_and_seal,
    _verify_seal_with_seal_strings,
    draw_dense_records_page,
    image_only_pdf_path,
    make_delivery_records_pdf,
    multi_page_pdf_path,
    pdf_dir,
    simple_pdf_path,
)


class TestPlainTextSealAndVerify:
    """T0: Plain text seal and verify."""

    def test_seal_simple_pdf(self, page: Page, simple_pdf_path: str):
        """Seal a simple text PDF and verify the download."""
        sealed, seal_result = _upload_and_seal(page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY)
        assert os.path.exists(sealed), "Sealed PDF was not downloaded"
        assert os.path.getsize(sealed) > 100, "Sealed PDF is too small"
        with open(sealed, "rb") as f:
            assert f.read(5) == b"%PDF-", "Sealed file is not a PDF"

    def test_verify_sealed_pdf(self, page: Page, simple_pdf_path: str):
        """Seal and verify a simple PDF using the actual seal strings."""
        sealed, seal_result = _upload_and_seal(page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY)
        
        # Verify the seal result was captured
        assert seal_result, "Seal result was not captured from UI message"
        assert seal_result.get("seal_strings"), "No seal strings captured — cannot verify"
        
        # Use the actual seal strings with known public key for verification
        verified = _verify_seal_with_seal_strings(
            page, seal_result, seal_result.get('document_id', ''), DEMO_PUBLIC_KEY
        )
        assert verified, "Verification failed for simple sealed PDF"


class TestMultiQrDocuments:
    """T1: Multi-QR documents (multi-page PDFs generate multiple QR seals)."""

    def test_seal_multi_page_pdf(self, page: Page, multi_page_pdf_path: str):
        """Seal a multi-page PDF and verify the download."""
        sealed, seal_result = _upload_and_seal(page, multi_page_pdf_path, private_key=DEMO_PRIVATE_KEY)
        assert os.path.exists(sealed), "Multi-page PDF was not sealed"
        assert os.path.getsize(sealed) > 100, "Sealed multi-page PDF is too small"
        with open(sealed, "rb") as f:
            assert f.read(5) == b"%PDF-", "Multi-page sealed file is not a PDF"

    def test_multi_page_verification(self, page: Page, multi_page_pdf_path: str):
        """Seal and verify a multi-page PDF."""
        sealed, seal_result = _upload_and_seal(page, multi_page_pdf_path, private_key=DEMO_PRIVATE_KEY)
        
        # Verify the seal result was captured with actual seal strings
        assert seal_result.get("seal_strings"), "No seal strings captured — cannot verify"
        
        verified = _verify_seal_with_seal_strings(
            page, seal_result, seal_result.get('document_id', ''), DEMO_PUBLIC_KEY
        )
        assert verified, "Verification failed for multi-page sealed PDF"


class TestPdfTextSealing:
    """T2: PDF text sealing (QR seals embed text payload)."""

    def test_seal_without_issuer_name_preserves_timestamp(self, page: Page, simple_pdf_path: str):
        """Issuer names are absent; the exact signed timestamp remains available."""
        sealed, seal_result = _upload_and_seal(page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY)
        assert os.path.exists(sealed), "Sealed PDF without issuer name was not downloaded"
        assert os.path.getsize(sealed) > 100, "Sealed PDF without issuer name is too small"
        assert "issuer" not in seal_result["full_result"]
        assert seal_result["full_result"]["timestamp"].endswith("Z")
        assert _verify_seal_with_seal_strings(page, seal_result, public_key=DEMO_PUBLIC_KEY)
        expect(page.locator("#resultMeta")).to_contain_text(seal_result["full_result"]["timestamp"])

    def test_seal_automatically_selects_encoding(self, page: Page, simple_pdf_path: str):
        """The stamping UI needs no encoding choice."""
        sealed, seal_result = _upload_and_seal(
            page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY
        )
        assert os.path.exists(sealed)
        assert seal_result["full_result"]["encoding_strategy"] == "automatic"
        _verify_seal_with_seal_strings(page, seal_result, public_key=DEMO_PUBLIC_KEY)

    def test_zlib_reduces_a_page_to_one_seal_and_verifies_printed_pixels(self, page: Page, tmp_path):
        source = tmp_path / "delivery-records.pdf"
        make_delivery_records_pdf(source)
        stamped, result = _upload_and_seal(page, str(source), private_key=DEMO_PRIVATE_KEY, layout="legal-footer")
        details = result["full_result"]
        assert details["encoding"] == "zlib"
        assert details["total_seals"] == 1
        assert next(c for c in details["candidate_reports"] if c["encoding"] == "plaintext")["qr_count"] >= 2
        assert details["compression_savings_pct"] > 50

        # Rasterize the saved PDF independently, then use the real image scanner.
        footer = tmp_path / "zlib-footer"
        subprocess.run(["pdftoppm", "-f", "1", "-singlefile", "-r", "200",
                        "-x", "0", "-y", "2200", "-W", "1700", "-H", "600",
                        "-png", stamped, str(footer)], check=True, capture_output=True)
        page.get_by_role("button", name="Use public key to verify", exact=True).click()
        show_file_inputs(page)
        page.get_by_label("Choose QR image", exact=True).set_input_files(footer.with_suffix(".png"))
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("Item 45: Received and inspected")

        # The photo analyzer must show restored text, not a Base64 dump.
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(f"{base_url}/test.html", wait_until="networkidle")
        page.locator("input[type=file]").set_input_files(footer.with_suffix(".png"))
        expect(page.locator(".payload-text")).to_contain_text("Item 45: Received and inspected", timeout=20000)
        expect(page.locator(".payload-text")).to_contain_text("signature not verified")

    def test_balanced_two_code_pdf_verifies_both_printed_grids(self, page: Page, tmp_path):
        source = tmp_path / "delivery-records.pdf"
        pdf = rl_canvas.Canvas(str(source), pagesize=letter)
        draw_dense_records_page(pdf)
        pdf.save()
        stamped, result = _upload_and_seal(page, str(source), private_key=DEMO_PRIVATE_KEY, layout="legal-footer")
        assert result["full_result"]["total_seals"] == 2
        page.get_by_role("button", name="Use public key to verify", exact=True).click()
        # Scan the second code first, using pixels from the saved PDF. Each
        # crop is the unchanged 2.75-inch square (550 pixels at 200 dpi).
        for index in [1, 0]:
            crop = tmp_path / f"balanced-{index}"
            subprocess.run(["pdftoppm", "-f", "1", "-singlefile", "-r", "200",
                            "-x", str(round((18 + index * 208) * 200 / 72)), "-y", "2200",
                            "-W", "550", "-H", "550", "-png", stamped, str(crop)],
                           check=True, capture_output=True)
            show_file_inputs(page)
            page.get_by_label("Choose QR image", exact=True).set_input_files(crop.with_suffix(".png"))
            status = "INCOMPLETE" if index == 1 else "Seal authenticated"
            show_seal_details(page)
            expect(page.get_by_role("heading", name=status, exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("Record 45:")


class TestImageOnlyPdfs:
    """Image-only pages must not receive a signature over empty text."""

    def test_seals_image_only_pdf_with_a_visual_reference(self, page: Page, image_only_pdf_path: str):
        sealed, result = _upload_and_seal(page, image_only_pdf_path, private_key=DEMO_PRIVATE_KEY)
        assert os.path.exists(sealed)
        expect(page.locator("#stamp-result")).to_contain_text("Appended 1 seal sheet containing the whole document.")
        assert result["full_result"]["evidence"]["visual"]
        assert not result["full_result"]["evidence"]["blank"]
        assert _verify_seal_with_seal_strings(page, result, result["document_id"], DEMO_PUBLIC_KEY)
        expect(page.get_by_role("img", name="Signed grayscale visual reference")).to_have_count(0)
        continue_to_page_review(page)
        expect(page.get_by_role("img", name="Signed grayscale visual reference")).to_be_visible()


class TestPdfExtractionIntegrity:
    def test_cjk_text_survives_browser_sealing(self, page: Page):
        source = str(Path(__file__).parent / "fixtures" / "cjk-text.pdf")
        sealed, seal_result = _upload_and_seal(page, source, private_key=DEMO_PRIVATE_KEY)
        assert os.path.exists(sealed)
        content = json.loads(seal_result["full_result"]["payload_json"])["content"]
        assert "Invoice 123" in content
        assert "承認金額は一万円です" in content
        assert _verify_seal_with_seal_strings(page, seal_result, seal_result["document_id"], DEMO_PUBLIC_KEY)
        expect(page.locator("#resultContent")).to_contain_text("承認金額は一万円です")

    def test_missing_cmap_cannot_sign_partial_text(self, browser):
        # Block service workers so this deliberately failed request cannot be
        # satisfied by a previous offline cache entry.
        with browser.new_context(service_workers="block") as context:
            blocked = []

            def fail_cmap(route):
                blocked.append(route.request.url)
                route.abort()

            context.route("**/pdfjs/**/cmaps/**", fail_cmap)
            page = context.new_page()
            source = str(Path(__file__).parent / "fixtures" / "cjk-text.pdf")
            self._assert_rejected(page, source, "Cannot reliably read all text")
            assert blocked, "The test must actually fail a character-map request"

    def test_filled_form_is_flattened_before_sealing(self, page: Page, tmp_path):
        source = tmp_path / "filled-form.pdf"
        pdf = rl_canvas.Canvas(str(source), pagesize=letter)
        pdf.drawString(72, 700, "Invoice amount:")
        pdf.acroForm.textfield(name="amount", value="12345.67 dollars", x=180, y=690, width=200, height=25)
        pdf.showPage()
        pdf.save()
        sealed, seal_result = _upload_and_seal(page, str(source), private_key=DEMO_PRIVATE_KEY, layout="automatic")
        assert os.path.exists(sealed)
        expect(page.locator("#stamp-result")).to_contain_text("Flattened 1 form field(s). Check the values in your sealed copy.")
        content = json.loads(seal_result["full_result"]["payload_json"])["content"]
        assert "12345.67 dollars" in content
        assert _verify_seal_with_seal_strings(page, seal_result, seal_result["document_id"], DEMO_PUBLIC_KEY)
        expect(page.locator("#resultContent")).to_contain_text("12345.67 dollars")

    def test_stale_form_appearance_is_rejected(self, page: Page, tmp_path):
        source = tmp_path / "stale-form.pdf"
        pdf = rl_canvas.Canvas(str(source), pagesize=letter)
        pdf.drawString(72, 700, "Invoice amount:")
        pdf.acroForm.textfield(name="amount", value="12345.67 dollars", x=180, y=690, width=200, height=25)
        pdf.showPage()
        pdf.save()
        data = source.read_bytes()
        assert data.count(b"/V (12345.67 dollars)") == 1
        # Same byte length keeps the xref valid while changing only the stored
        # value, leaving the compressed visible appearance at the old amount.
        source.write_bytes(data.replace(b"/V (12345.67 dollars)", b"/V (99999.99 dollars)"))
        self._assert_rejected(page, str(source), "saved appearance that does not match its value")

    @staticmethod
    def _assert_rejected(page, source, message):
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base_url, wait_until="networkidle")
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        expect(page.get_by_role("button", name="Generate key pair", exact=True)).to_be_enabled()
        page.get_by_label("Open PDF", exact=True).set_input_files(source)
        page.get_by_label("Private Key", exact=True).fill(DEMO_PRIVATE_KEY)
        downloads = []
        page.on("download", lambda download: downloads.append(download))
        page.get_by_role("button", name="Seal and save PDF", exact=True).click()
        expect(page.locator("#stamp-result")).to_contain_text(message, timeout=30_000)
        assert not downloads, "Rejected PDF must not produce a signed download"


class TestExistingSealCompatibility:
    """T5: Existing seal compatibility (re-verify seals from known documents)."""

    def test_seal_reseal_compatibility(self, page: Page, simple_pdf_path: str):
        """Seal a document, then re-seal the result — verify compatibility."""
        # First seal
        sealed1, seal_result1 = _upload_and_seal(
            page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY
        )
        assert os.path.exists(sealed1)

        # Re-seal the already-sealed PDF
        sealed2, seal_result2 = _upload_and_seal(
            page, sealed1, private_key=DEMO_PRIVATE_KEY
        )
        assert os.path.exists(sealed2)

        # Verify the re-sealed PDF using the actual seal strings
        assert seal_result2.get("seal_strings"), "No seal strings captured — cannot verify"
        verified = _verify_seal_with_seal_strings(
            page, seal_result2, seal_result2.get('document_id', ''), DEMO_PUBLIC_KEY
        )
        assert verified, "Re-sealed PDF should still verify"


def test_edit_page_layout_repair_overlap_and_retry(page: Page, tmp_path):
    """Sealing must stop on a misplaced QR and keep the other page's footer."""
    from browser_helpers import BASE_URL

    source = tmp_path / "fictional-packet.pdf"
    document = rl_canvas.Canvas(str(source), pagesize=letter)
    document.drawString(72, 715, "Fictional delivery record 011")
    document.showPage()
    document.drawString(72, 715, "Fictional receipt 012")
    document.rect(285, 120, 240, 240)
    document.showPage()
    document.save()
    page.set_viewport_size({"width": 380, "height": 844})
    page.goto(BASE_URL)
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_label("Private Key", exact=True).fill(DEMO_PRIVATE_KEY)
    page.get_by_label("Open PDF", exact=True).set_input_files(source)
    page.get_by_role("button", name="Edit page layouts").click()
    layout = page.get_by_role("combobox", name="Seal on this page")
    layout.select_option("legal-footer")
    page.get_by_role("button", name="Next page").click()
    page.get_by_role("button", name="Use box", exact=True).click()
    expect(layout).to_have_value("visible")
    left = page.get_by_label("Left (pt)")
    top = page.get_by_label("Top (pt)")
    saved_left, saved_top = left.input_value(), top.input_value()
    left.fill("36")
    top.fill("36")
    page.get_by_role("button", name="Apply layouts").click()
    downloads = []
    page.on("download", lambda item: downloads.append(item))
    page.get_by_role("button", name="Seal and save PDF").click()
    expect(page.get_by_text("Page 2 failed to seal")).to_be_visible(timeout=60000)
    expect(page.get_by_role("alert")).to_contain_text("overlap")
    assert downloads == []
    expect(left).to_have_value("36")
    page.get_by_role("button", name="Previous page").click()
    expect(layout).to_have_value("legal-footer")
    page.get_by_role("button", name="Next page").click()
    left.fill(saved_left)
    top.fill(saved_top)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    with page.expect_download(timeout=60000) as saved:
        page.get_by_role("button", name="Retry", exact=True).click()
    expect(page.locator("#stamp-result")).to_contain_text("footer added to page(s) 1")
    data = Path(saved.value.path()).read_bytes()
    assert data.startswith(b"%PDF-") and b"%QRED-FINAL-PDF-1 " in data
    assert len(downloads) == 1

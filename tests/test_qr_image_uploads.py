"""Browser recovery of QR seals from independently rendered images."""

import os
from pathlib import Path
import pytest
from fixture_support import fixture_path
from playwright.sync_api import Page, expect
from browser_helpers import show_seal_details, show_file_inputs
from deployment_helpers import (
    DEMO_PUBLIC_KEY,
    _invoice_camera_pixels,
    _open_verification_key,
)


class TestRenderedQrImageUploads:
    """Use actual downloaded-PDF pixels, without manual strings or test hooks."""

    PUBLIC_KEY = DEMO_PUBLIC_KEY
    FIXTURES = fixture_path("compact-qr")

    @pytest.mark.parametrize("image_name", [
        "invoice-footer-300dpi.png",
        "invoice-full-300dpi.png",
        "inventory-four-inch-300dpi.png",
    ])
    def test_verifies_previously_unreadable_rendered_image(self, page: Page, image_name):
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"))
        expect(page.get_by_label("Open issuer public key file", exact=True)).to_be_hidden()
        expect(page.locator("#issuer-key-options")).to_have_js_property("open", False)
        home = page.locator('[data-qred-view="home"]')
        expect(home.get_by_text("More options", exact=True)).to_have_count(0)
        expect(home.get_by_text("Use issuer public key", exact=True)).to_have_count(0)
        expect(home.get_by_role("button", name="File", exact=True)).to_be_visible()
        show_file_inputs(page)
        page.get_by_label("Choose QR image", exact=True).set_input_files(str(self.FIXTURES / image_name))
        _open_verification_key(page, self.PUBLIC_KEY)
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("Approved total: $123.45" if "invoice" in image_name else "Inventory dispatch QA-1042")
        _open_verification_key(page, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=")
        show_seal_details(page)
        expect(page.get_by_role("heading", name="INVALID", exact=True)).to_be_visible()

    def test_mobile_image_upload_waits_for_both_distinct_seals(self, page: Page):
        page.set_viewport_size({"width": 390, "height": 844})
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"))
        show_file_inputs(page)
        upload = page.get_by_label("Choose QR image", exact=True)
        upload.set_input_files(str(self.FIXTURES / "manifest-seal-1-300dpi.png"))
        show_seal_details(page)
        expect(page.get_by_role("heading", name="INCOMPLETE", exact=True)).to_be_visible(timeout=20000)
        _open_verification_key(page, self.PUBLIC_KEY)
        upload.set_input_files(str(self.FIXTURES / "manifest-seal-1-300dpi.png"))
        show_seal_details(page)
        expect(page.get_by_role("heading", name="INCOMPLETE", exact=True)).to_be_visible()
        upload.set_input_files(str(self.FIXTURES / "manifest-seal-2-300dpi.png"))
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("END OF MANIFEST - 56 synthetic line items.")

    def test_verifies_image_with_damaged_byte_header(self, page: Page):
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"))
        show_file_inputs(page)
        page.get_by_label("Choose QR image", exact=True).set_input_files({
            "name": "damaged-invoice.png", "mimeType": "image/png", "buffer": _invoice_camera_pixels(damaged=True),
        })
        _open_verification_key(page, self.PUBLIC_KEY)
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("Approved total: $123.45")
        _open_verification_key(page, "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=")
        show_seal_details(page)
        expect(page.get_by_role("heading", name="INVALID", exact=True)).to_be_visible()

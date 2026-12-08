"""Verify the first original fictional image with an independently imported issuer key."""

import pytest
from playwright.sync_api import expect

from browser_helpers import BASE_URL, browse_files, show_seal_details
from fixture_support import DEMO_PUBLIC_KEY, fixture_path


INVOICE_PHOTO = fixture_path("compact-qr", "invoice-full-300dpi.png")


@pytest.mark.parametrize(
    "path,preload_key",
    [("/", True), ("/", False), ("/verify.htm", True)],
    ids=["home", "home-document-first", "standalone"],
)
def test_imported_issuer_key_authenticates_the_first_selected_image(page, path, preload_key):
    """Use the actual file picker, image decoder, QR worker and verifier.

    The optional default-key endpoint cannot authenticate this fixture. The
    only supplied evidence is its original PNG and the uploaded public key;
    expected text is asserted after recovery, never injected into recognition.
    """
    page.set_viewport_size({"width": 390, "height": 844})
    page.context.route("**/api/keys/default", lambda route: route.fulfill(
        status=503, json={"error": "No default verification key in this test"},
    ))
    page.goto(BASE_URL + path, wait_until="networkidle")

    key_input = page.get_by_label("Open issuer public key file", exact=True)
    details = page.locator("#issuer-key-options" if path == "/" else "#issuerKeyControls")
    expect(details).to_have_js_property("open", False)
    expect(key_input).to_be_hidden()
    expect(page.locator(".verification-result, .seal-item")).to_have_count(0)

    if path == "/":
        home = page.locator('[data-qred-view="home"]')
        expect(home.get_by_text("More options", exact=True)).to_have_count(0)
        expect(home.get_by_text("Use issuer public key", exact=True)).to_have_count(0)

    def import_key():
        expect(details).to_have_js_property("open", True)
        expect(key_input).to_be_visible()
        key_input.set_input_files({
            "name": "issuer-public-key.txt", "mimeType": "text/plain",
            "buffer": DEMO_PUBLIC_KEY.encode(),
        })
        expect(page.get_by_text(
            "Public key opened. New and collected seals are checked with this key.", exact=True,
        )).to_be_visible()

    if preload_key:
        if path == "/":
            # Enter the actual document check via File, without selecting a file yet.
            with page.expect_file_chooser() as chosen:
                browse_files(page)
            chosen.value.set_files([])
            expect(page.locator('[data-qred-view="check"]')).to_be_visible()
        details.locator("summary").click()
        import_key()
        expect(page.locator(".verification-result, .seal-item")).to_have_count(0)

    # The full-resolution saved PDF raster also meets the standalone page-photo
    # size requirement. Do not replace it with a generated QR or inject a seal.
    with page.expect_file_chooser() as chosen:
        browse_files(page)
    chosen.value.set_files(INVOICE_PHOTO)
    if not preload_key:
        # A local-key seal must expose the key importer and remain unverified
        # until the correct independently obtained key is supplied.
        expect(details).to_have_js_property("open", True, timeout=60000)
        show_seal_details(page)
        expect(page.get_by_role("heading", name="UNVERIFIED", exact=True)).to_be_visible(timeout=60000)
        import_key()
    show_seal_details(page)

    if path == "/":
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=60000)
        expect(page.locator(".verification-result pre")).to_contain_text("Approved total: $123.45")
    else:
        expect(page.locator("#resultStatus")).to_have_text("Seal authenticated", timeout=60000)
        expect(page.locator("#resultContent")).to_contain_text("Approved total: $123.45")

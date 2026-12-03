"""Import an issuer key before decoding the first original fictional image."""

from pathlib import Path

import pytest
from playwright.sync_api import expect

from browser_helpers import BASE_URL, browse_files, show_seal_details
from test_qred_deployment import DEMO_PUBLIC_KEY


INVOICE_PHOTO = Path(__file__).parent / "fixtures" / "compact-qr" / "invoice-full-300dpi.png"


@pytest.mark.parametrize("path", ["/", "/verify.htm"], ids=["home", "standalone"])
def test_imported_issuer_key_authenticates_the_first_selected_image(page, path):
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
        issuer_key = page.get_by_role("button", name="Use issuer public key", exact=True)
        expect(issuer_key).to_be_hidden()
        page.locator(".qred-check-options > summary").click()
        expect(issuer_key).to_be_visible()
        issuer_key.click()
        expect(page.locator('[data-qred-view="check"]')).to_be_visible()
        expect(details.locator("summary")).to_be_focused()
    else:
        details.locator("summary").click()
    expect(details).to_have_js_property("open", True)
    expect(key_input).to_be_visible()
    key_input.set_input_files({
        "name": "issuer-public-key.txt", "mimeType": "text/plain",
        "buffer": DEMO_PUBLIC_KEY.encode(),
    })
    expect(page.get_by_text(
        "Public key opened. New and collected seals are checked with this key.", exact=True,
    )).to_be_visible()
    expect(page.locator(".verification-result, .seal-item")).to_have_count(0)

    # The full-resolution saved PDF raster also meets the standalone page-photo
    # size requirement. Do not replace it with a generated QR or inject a seal.
    with page.expect_file_chooser() as chosen:
        browse_files(page)
    chosen.value.set_files(INVOICE_PHOTO)
    show_seal_details(page)

    if path == "/":
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=60000)
        expect(page.locator(".verification-result pre")).to_contain_text("Approved total: $123.45")
    else:
        expect(page.locator("#resultStatus")).to_have_text("Seal authenticated", timeout=60000)
        expect(page.locator("#resultContent")).to_contain_text("Approved total: $123.45")

"""Exercise the real file picker, issuer signature and signed-element digests offline."""
import base64
from datetime import datetime, timezone

from playwright.sync_api import expect

from browser_helpers import BASE_URL, OfflineNetworkGuard, browse_files, wait_for_offline_resources
from fixture_support import fixture_path


def test_import_and_clear_iso_mdoc_offline(browser):
    example = base64.b64decode(fixture_path("iso-mdoc", "annex-d-response.b64").read_bytes())
    assert example.count(b"Doe") == 1
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        # The Annex D credential expired in 2021. Only the clock changes.
        page.clock.set_fixed_time(datetime(2021, 1, 1, tzinfo=timezone.utc))
        page.goto(BASE_URL, wait_until="networkidle")
        wait_for_offline_resources(page)
        guard.block()
        result = page.get_by_role("region", name="ISO mdoc check")

        def open_file(data):
            with page.expect_file_chooser() as picker:
                browse_files(page)
            picker.value.set_files({"name": "presentation.mdoc", "mimeType": "application/cbor", "buffer": data})

        open_file(example)
        expect(result.get_by_role("heading", name="Issuer signature verified")).to_be_visible()
        expect(result).to_contain_text("Issuer authority unknown")
        result.locator("summary").filter(has_text="Disclosed fields").click()
        expect(result.get_by_text("Doe", exact=True)).to_be_visible()
        expect(result).to_contain_text("family_name")
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(page.locator("body")).not_to_contain_text("Doe")

        open_file(example.replace(b"Doe", b"Poe"))
        expect(result.get_by_role("alert")).to_be_visible()
        expect(result).not_to_contain_text("Poe")
        expect(result).not_to_contain_text("Issuer signature verified")
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()

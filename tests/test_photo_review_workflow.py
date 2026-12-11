"""Guided photo verification, review, privacy and mobile navigation."""

import base64
import hashlib
import io
import json
import os
import re
from pathlib import Path
import pytest
from PIL import Image
from playwright.sync_api import expect
from browser_helpers import continue_to_page_review, start_camera, browse_files, OfflineNetworkGuard, wait_for_offline_resources
from photo_verification_helpers import (
    PUBLIC_KEY,
    TEXT,
    camera_paper,
    page_image,
    persistent_state,
    prepare_reader,
    sealed_text,
)


SIGNING_KEY_ID = hashlib.sha256(base64.urlsafe_b64decode(PUBLIC_KEY)).hexdigest()[:16]


def test_browsing_photos_from_camera_finishes_collection_and_checks_text(browser, sealed_text):
    context = browser.new_context(service_workers="allow", viewport={"width": 393, "height": 873})
    try:
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page = context.new_page()
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"), wait_until="networkidle")
        prepare_reader(page)
        camera_paper(page, "", None, border=False)
        start_camera(page)
        page.wait_for_function("document.querySelector('video')?.readyState >= 2")
        for index, text in enumerate([TEXT + "\n900", TEXT.replace("Friday", "Monday")]):
            paper = Image.open(io.BytesIO(page_image(text)["buffer"]))
            qr = Image.open(io.BytesIO(base64.b64decode(sealed_text[index]["qr"]))).convert("L")
            qr = qr.point(lambda value: 224 if value < 128 else 255).resize((900, 900), Image.Resampling.NEAREST)
            paper.paste(qr.convert("RGB"), (150, 620))
            photo = Image.new("RGB", (1440, 1920), (55, 55, 55)); photo.paste(paper, (120, 160))
            output = io.BytesIO(); photo.save(output, format="JPEG", quality=95)
            with page.expect_file_chooser() as picked:
                browse_files(page)
            picked.value.set_files({"name": f"page-{index+1}.jpg", "mimeType": "image/jpeg", "buffer": output.getvalue()})
            expect(page.locator("video")).to_have_count(0)
            signer = page.get_by_role("region", name="Signer information", exact=True)
            expect(signer).to_have_attribute("data-page-count", str(index + 1), timeout=30000)
        continue_to_page_review(page)
        expect(page.locator(".page-check-list button")).to_have_count(2)
        expect(page.locator("video")).to_have_count(0, timeout=10000)
        expect(page.get_by_role("region", name="Document check").get_by_text("All 2 pages collected.", exact=True)).to_be_visible()
        expect(page.get_by_text("Show the next page, or review the pages captured so far.", exact=True)).to_have_count(0)
        expect(page.get_by_role("region", name="Review Page 2 of 2").locator(".review-machine-reading")).to_contain_text("Monday", timeout=60000)
        review = page.get_by_role("region", name="Review Page 2 of 2")
        expect(review.get_by_text("Check the seal against the document", exact=True)).to_be_visible()
        review.get_by_role("button", name="Difference found", exact=True).click()
        addition = page.get_by_role("region", name="Review Page 1 of 2")
        expect(addition.get_by_text("Check for extra text or marks", exact=True)).to_be_visible()
        expect(addition.locator(".review-machine-reading")).to_contain_text("900")
        assert page.evaluate("window.__cameraTracks.every(track => track.readyState === 'ended')")
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(page.locator(".photo-stage img")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
@pytest.mark.parametrize("offline", [False, True], ids=["network-guard", "airplane-mode"])
def test_guided_pages_find_changed_word_and_clear_without_persistence(browser, sealed_text, path, offline, tmp_path):
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932})
    try:
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        guard = OfflineNetworkGuard(context, base_url)
        context.route("**/api/keys/default", lambda route: route.fulfill(status=200, json={"public_key": PUBLIC_KEY}))
        page = context.new_page(); downloads = []
        page.on("download", lambda download: downloads.append(download))
        page.goto(base_url + path, wait_until="networkidle")
        wait_for_offline_resources(page, photo=True)
        if path != "/":
            page.locator("#publicKeyFileInput").set_input_files({
                "name": "issuer-public.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
            })
        prepare_reader(page)
        page.wait_for_load_state("networkidle")
        baseline = persistent_state(page)
        guard.check_instrumentation(page); guard.block(offline=offline)
        # Page 1 is unchanged. Page 2 carries its original valid seal but an altered word.
        camera_paper(page, TEXT, sealed_text[0]["qr"])
        start_camera(page)
        expect(page.locator(".collection-progress, .ar-collection-progress, #statusText").filter(has_text="1 of 2 pages").first).to_be_visible(timeout=30000)
        camera_paper(page, TEXT.replace("Friday", "Monday"), sealed_text[1]["qr"])
        signer = page.get_by_role("region", name="Signer information", exact=True)
        expect(signer).to_have_attribute("data-page-count", "2", timeout=60000)
        expect(signer).to_contain_text(SIGNING_KEY_ID)
        expect(page.get_by_role("navigation", name="Page checks")).to_have_count(0)
        expect(page.locator(".review-reading")).to_have_count(0)
        continue_to_page_review(page)
        review = page.get_by_role("region", name="Review Page 2 of 2", exact=True)
        expect(review).to_be_visible(timeout=60000)
        expect(review.locator(".review-sealed-text")).to_contain_text("Friday")
        expect(review.locator(".review-machine-reading")).to_contain_text("Monday")
        page.go_back()
        expect(signer.get_by_role("heading", name="Signer information", exact=True)).to_be_focused()
        page.go_forward()
        expect(review.locator(".review-machine-reading")).to_contain_text("Monday")
        expect(review.get_by_role("button", name="Different or extra text: Monday", exact=True)).to_be_visible()
        expect(review.get_by_role("img", name="Magnified photo difference").first).to_be_visible()
        automatic = review.get_by_role("checkbox", name="Automatically load next", exact=True)
        expect(automatic).to_be_checked()
        review.get_by_role("button", name="Difference found", exact=True).click()
        summary = page.get_by_role("region", name="Review summary", exact=True)
        expect(summary).to_contain_text("Review finished — discrepancies recorded")
        expect(summary.get_by_role("region", name="Signer information", exact=True)).to_contain_text(SIGNING_KEY_ID)
        expect(summary.get_by_role("heading", name="Review summary", exact=True)).to_be_focused()
        page.go_back()
        expect(review.get_by_role("button", name="Difference found", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(review.get_by_role("heading", name="Reading 1 of 1", exact=True)).to_be_focused()
        page.go_forward()
        expect(summary).to_contain_text("Review finished — discrepancies recorded")
        page.go_back()
        expect(review).to_be_visible()
        # History may remember where to return, but cannot retain document evidence.
        history_state = page.evaluate("JSON.stringify(history.state)")
        for private_value in [TEXT, "Monday", PUBLIC_KEY, SIGNING_KEY_ID, "data:image", "blob:"]:
            assert private_value not in history_state
        page.get_by_role("button", name=re.compile("Page 1 of 2.*Recognized text matches")).click()
        clean_review = page.get_by_role("region", name="Review Page 1 of 2", exact=True)
        expect(clean_review).to_be_visible()
        expect(clean_review.locator(".review-machine-reading")).to_have_count(0)
        page.get_by_role("button", name=re.compile("Page 2 of 2.*Review needed")).click()
        expect(review).to_be_visible()
        expect(review.get_by_role("button", name="Difference found", exact=True)).to_have_attribute("aria-pressed", "true")
        review.get_by_role("button", name="Review summary", exact=True).click()
        summary = page.get_by_role("region", name="Review summary", exact=True)
        expect(summary).to_contain_text("Review finished — discrepancies recorded")
        expect(summary.get_by_role("heading", name="Review summary", exact=True)).to_be_focused()
        summary.get_by_role("button", name="Revisit readings", exact=True).click()
        # Revisit may open the clean first page; the page buttons return to the recorded finding.
        page.get_by_role("button", name=re.compile("Page 2 of 2.*Review needed")).click()
        expect(review.get_by_role("button", name="Difference found", exact=True)).to_have_attribute("aria-pressed", "true")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.locator("input[capture]").count() == 0
        assert persistent_state(page) == baseline
        page.screenshot(path=str(tmp_path / "page-2-difference.png"), full_page=True)

        # A different page, even with the same signed text, cannot replace page 2.
        # No visible border exercises the manual quality override on retakes.
        camera_paper(page, TEXT, sealed_text[0]["qr"], border=False)
        review.get_by_role("button", name="Retake this page", exact=True).click()
        page.get_by_role("dialog").get_by_role("button", name="Capture now").click()
        expect(page.get_by_role("dialog").get_by_role("alert")).to_contain_text("does not match Page 2", timeout=30000)
        expect(review.locator(".review-machine-reading")).to_contain_text("Monday")
        page.get_by_role("button", name="Cancel retake", exact=True).click()

        # A retake stays in QRed's camera and replaces the old image and verdict.
        camera_paper(page, TEXT, sealed_text[1]["qr"], border=False)
        review.get_by_role("button", name="Retake this page", exact=True).click()
        dialog = page.get_by_role("dialog")
        expect(dialog.get_by_role("button", name="Capture now")).to_be_enabled()
        dialog.get_by_role("button", name="Capture now").click()
        expect(review.locator(".photo-summary")).to_contain_text("Recognized text matches the signed text", timeout=60000)
        expect(review.locator(".review-machine-reading")).to_have_count(0)

        # A deletion and an unreadable page must never become a matching result.
        for text, expected in [(TEXT.replace("Payment due Friday", ""), "to review"), ("", "No text could be read")]:
            camera_paper(page, text, sealed_text[1]["qr"], border=False)
            review.get_by_role("button", name="Retake this page", exact=True).click()
            page.get_by_role("dialog").get_by_role("button", name="Capture now").click()
            if expected == "to review":
                expect(review.locator(".review-progress")).to_contain_text("reviewed", timeout=60000)
            else:
                expect(review.locator(".photo-summary")).to_contain_text(expected, timeout=60000)

        review.get_by_role("button", name="Review summary", exact=True).click()
        page.get_by_role("region", name="Review summary", exact=True).get_by_role("button", name="Check another document", exact=True).click()
        expect(page.locator(".photo-stage img")).to_have_count(0)
        expect(page.locator(".page-check-list button")).to_have_count(0)
        expect(page.locator(".verification-result")).to_have_count(0)
        assert "Monday" not in page.locator("body").inner_text()
        assert page.evaluate("window.__cameraTracks.every(track => track.readyState === 'ended')")
        expect(page.get_by_role("status").filter(has_text="Check cleared. Camera off.")).to_be_visible()
        assert downloads == []
        assert persistent_state(page) == baseline
        guard.assert_quiet()
    except Exception:
        if 'page' in locals() and not page.is_closed():
            page.screenshot(path=str(tmp_path / "verification-failure.png"), full_page=True)
        raise
    finally:
        context.close()


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
@pytest.mark.parametrize("viewport", [{"width": 360, "height": 800}, {"width": 390, "height": 844}])
def test_partial_page_check_has_next_page_guidance_and_focus(browser, sealed_text, path, viewport, tmp_path):
    context = browser.new_context(viewport=viewport, is_mobile=True, has_touch=True, service_workers="allow")
    try:
        page = context.new_page()
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000") + path, wait_until="networkidle")
        if path != "/":
            page.locator("#publicKeyFileInput").set_input_files({"name": "key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode()})
            expect(page.get_by_text("Camera photos stay on this device.", exact=False)).to_be_visible()
        camera_paper(page, TEXT.replace("Friday", "Monday").replace("123.45", "923.45"), sealed_text[1]["qr"])
        start_camera(page)
        expect(page.locator(".ar-collection-progress, #statusText").filter(has_text="Page 2 captured. Show page 1.")).to_be_visible(timeout=45000)
        if path == "/verify.htm":
            assert page.locator("#sealList").evaluate("e => e.scrollWidth <= e.clientWidth")
        page.get_by_role("button", name="Check this page now", exact=True).click()
        signer = page.get_by_role("region", name="Signer information", exact=True)
        expect(signer).to_contain_text(SIGNING_KEY_ID)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.get_by_role("button", name="Continue to page review", exact=True).tap()
        review = page.get_by_role("region", name="Review Page 2 of 2", exact=True)
        expect(review.locator(".review-machine-reading")).to_contain_text("923.45", timeout=60000)
        expect(review.get_by_role("heading", name=re.compile("Page 2"))).to_be_focused()
        def assert_review_visible():
            card = review.locator(".photo-differences > ol").bounding_box()
            crop = review.get_by_role("img", name="Magnified photo difference").first.bounding_box()
            thumbnail = review.get_by_role("img", name="Page thumbnail showing text location").first
            location = thumbnail.bounding_box()
            navigation = review.get_by_role("group", name="Reading navigation").bounding_box()
            choices = review.get_by_role("group", name="Is there an actual difference in the text?").bounding_box()
            assert choices["y"] + choices["height"] <= navigation["y"], (choices, navigation)
            decision_buttons = review.get_by_role("group", name="Is there an actual difference in the text?").get_by_role("button")
            expect(decision_buttons).to_have_text(["No difference", "Difference found", "Can't tell"])
            for choice in decision_buttons.all():
                assert choice.bounding_box()["height"] >= 44
            automatic = review.get_by_role("checkbox", name="Automatically load next", exact=True)
            option = automatic.locator("xpath=ancestor::label")
            option_box = option.bounding_box()
            checkbox_box = automatic.bounding_box()
            wording = option.locator("span")
            text_box = wording.bounding_box()
            diagnostics = review.locator(".review-machine-reading")
            expect(diagnostics.locator("summary")).to_have_text("Text recognition details")
            disclosure_box = diagnostics.locator("summary").bounding_box()
            # A large tap target can still hide a full-width checkbox and a
            # crushed, vertically wrapped label. Check the actual contents too.
            assert 16 <= checkbox_box["width"] <= 24, checkbox_box
            assert 16 <= checkbox_box["height"] <= 24, checkbox_box
            assert 44 <= option_box["height"] <= 64, option_box
            assert text_box["width"] >= 90, text_box
            assert text_box["height"] <= 2 * wording.evaluate("e => parseFloat(getComputedStyle(e).lineHeight)") + 1, text_box
            assert text_box["x"] >= checkbox_box["x"] + checkbox_box["width"], (checkbox_box, text_box)
            assert text_box["x"] + text_box["width"] <= option_box["x"] + option_box["width"] + 1, (option_box, text_box)
            expect(review.locator(".photo-differences .review-machine-reading")).to_have_count(0)
            # The wording, photo crop, and navigation must be visible together.
            # A visible button alone does not make review usable.
            assert 0 <= card["y"] <= crop["y"], (card, crop)
            assert crop["y"] + crop["height"] <= navigation["y"], (crop, navigation)
            assert 0 <= location["y"] < location["y"] + location["height"] <= navigation["y"], location
            assert 100 <= location["width"] <= 160 and 130 <= location["height"] <= 224, location
            reference = review.locator(".review-sealed-text").bounding_box()
            assert location["x"] + location["width"] < reference["x"], (location, reference)
            assert location["y"] + location["height"] < crop["y"], (location, crop)
            assert crop["width"] >= card["width"] * .85, (card, crop)
            expect(review.locator(".review-machine-reading")).not_to_have_attribute("open", "")
            expect(review.locator(".review-machine-reading .review-wording").last).not_to_be_visible()
            # Sticky navigation can sit flush with the viewport's bottom edge.
            # It must fit entirely, while the evidence/choices remain above it.
            assert navigation["y"] + navigation["height"] <= viewport["height"], navigation
            overview = review.get_by_role("img", name="Page photo being compared with signed text").bounding_box()
            assert overview["y"] > navigation["y"] + navigation["height"]
            full_page = review.get_by_role("region", name="Full page photo", exact=True).bounding_box()
            photo_actions = review.locator(":scope > .photo-actions").bounding_box()
            assert disclosure_box["y"] >= full_page["y"] + full_page["height"], (full_page, disclosure_box)
            assert disclosure_box["y"] >= photo_actions["y"] + photo_actions["height"], (photo_actions, disclosure_box)
            assert review.locator(".photo-differences > ol").evaluate("e => e.scrollHeight === e.clientHeight")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            # The locator uses full-photo coordinates, highlights only the
            # selected finding, and agrees with the magnified crop.
            regions = thumbnail.locator(".difference-location-mark").evaluate_all(
                "els => els.map(e => ['x','y','width','height'].map(a => e.getAttribute(a)))")
            closeup = review.get_by_role("img", name="Magnified photo difference").first
            assert regions == closeup.locator("rect").evaluate_all(
                "els => els.map(e => ['x','y','width','height'].map(a => e.getAttribute(a)))")
            assert thumbnail.locator("image").get_attribute("href") == closeup.locator("image").get_attribute("href")
            return regions
        first_location = assert_review_visible()
        # Reapplying the production form styles last must not resize a checkbox
        # into a full-width text field or make its label unreadable.
        page.add_style_tag(path=str(Path(__file__).resolve().parents[1] / "frontend/src/verification.css"))
        assert assert_review_visible() == first_location
        diagnostics = review.locator(".review-machine-reading")
        diagnostics.locator("summary").tap()
        expect(diagnostics.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_visible()
        expect(diagnostics).to_contain_text("923.45")
        review.get_by_role("button", name="Back to reading", exact=True).tap()
        review.get_by_role("button", name="Next reading", exact=True).tap()
        expect(diagnostics).not_to_have_attribute("open", "")
        expect(review.locator(".review-sealed-text")).to_contain_text("Friday")
        diagnostics.locator("summary").tap()
        expect(diagnostics.get_by_role("heading", name="Reading 2 of 2", exact=True)).to_be_visible()
        expect(diagnostics).to_contain_text("Monday")
        review.get_by_role("button", name="Back to reading", exact=True).tap()
        review.get_by_role("button", name="Previous reading", exact=True).tap()
        expect(diagnostics).not_to_have_attribute("open", "")
        expect(review.locator(".review-sealed-text")).to_contain_text("123.45")
        assert assert_review_visible() == first_location
        automatic = review.get_by_role("checkbox", name="Automatically load next", exact=True)
        expect(automatic).to_be_checked()
        expect(automatic).to_be_visible()
        automatic_label = automatic.locator("xpath=ancestor::label").bounding_box()
        assert automatic_label["height"] >= 44, automatic_label
        # Every recorded choice advances; returning changes position, never the
        # decision. Clearing the same choice must leave this reading open.
        for label in ["Difference found", "No difference", "Can't tell"]:
            review.get_by_role("button", name=label, exact=True).tap()
            expect(review.get_by_role("heading", name="Reading 2 of 2", exact=True)).to_be_focused()
            expect(review.locator(".review-sealed-text")).to_contain_text("Friday")
            assert assert_review_visible() != first_location
            page.go_back()
            expect(review.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_focused()
            expect(review.get_by_role("button", name=label, exact=True)).to_have_attribute("aria-pressed", "true")
            expect(automatic).to_be_checked()
            review.get_by_role("button", name=label, exact=True).tap()
            expect(review.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_visible()
            expect(review.get_by_role("button", name=label, exact=True)).to_have_attribute("aria-pressed", "false")
            page.go_forward()
            expect(review.get_by_role("heading", name="Reading 2 of 2", exact=True)).to_be_focused()
            page.go_back()
            expect(review.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_focused()
            expect(review.get_by_role("button", name=label, exact=True)).to_have_attribute("aria-pressed", "false")
        automatic.uncheck()
        expect(automatic).not_to_be_checked()
        choices = review.get_by_role("group", name="Is there an actual difference in the text?").get_by_role("button")
        before_choices = [choice.bounding_box() for choice in choices.all()]
        before_navigation = review.get_by_role("group", name="Reading navigation").bounding_box()
        for label in ["Difference found", "No difference", "Can't tell", "Can't tell"]:
            review.get_by_role("button", name=label, exact=True).tap()
            assert [choice.bounding_box() for choice in choices.all()] == before_choices
            assert review.get_by_role("group", name="Reading navigation").bounding_box() == before_navigation
        review.get_by_role("button", name="Previous step, signer information", exact=True).tap()
        expect(signer).to_be_visible()
        expect(review).to_have_count(0)
        page.get_by_role("button", name="Continue to page review", exact=True).tap()
        expect(automatic).not_to_be_checked()
        expect(review.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_visible()
        review.get_by_role("button", name="Difference found", exact=True).tap()
        review.get_by_role("button", name="Next reading", exact=True).click()
        expect(review.locator(".review-sealed-text")).to_contain_text("Friday")
        expect(automatic).not_to_be_checked()
        assert assert_review_visible() != first_location
        # Recording the final decision must not introduce a status banner or
        # move the active controls.
        before_choices = [choice.bounding_box() for choice in choices.all()]
        before_navigation = review.get_by_role("group", name="Reading navigation").bounding_box()
        for label in ["Difference found", "No difference", "Can't tell", "Can't tell"]:
            review.get_by_role("button", name=label, exact=True).tap()
            assert [choice.bounding_box() for choice in choices.all()] == before_choices
            assert review.get_by_role("group", name="Reading navigation").bounding_box() == before_navigation
        expect(review.get_by_role("button", name="Review summary", exact=True)).to_be_enabled()
        review.get_by_role("button", name="Previous reading", exact=True).click()
        review.get_by_role("button", name="Difference found", exact=True).tap()
        expect(review.locator(".review-sealed-text")).to_contain_text("123.45")
        assert assert_review_visible() == first_location
        review.get_by_role("button", name="All page highlights", exact=True).click()
        expect(review.get_by_role("heading", name="Full page", exact=True)).to_be_focused()
        # A finger can land beside the thin word outline. The closest marked
        # word must open, even where two enlarged touch areas overlap.
        marked = review.get_by_role("button", name="Different or extra text: Monday", exact=True).bounding_box()
        page.touchscreen.tap(marked["x"] + marked["width"] / 2, marked["y"] + marked["height"] + 16)
        expect(review.get_by_role("heading", name="Reading 2 of 2", exact=True)).to_be_focused()
        assert_review_visible()
        expect(page.get_by_text("Other pages have not been checked.", exact=False)).to_be_visible()
        # Enlargement must use the same evidence, return to the same reading,
        # and remain usable without the highlight obscuring a small character.
        review.get_by_role("button", name="Enlarge close-up", exact=True).click()
        enlarged = page.get_by_role("dialog", name="Enlarged close-up", exact=True)
        expect(enlarged).to_be_visible()
        expect(enlarged.get_by_role("button", name="Back to review", exact=True)).to_be_focused()
        enlarged.get_by_role("checkbox", name="Show highlight", exact=True).uncheck()
        expect(enlarged.locator(".difference-location-mark")).to_have_count(0)
        zoom = enlarged.get_by_role("group", name="Image zoom", exact=True)
        for label, selected in [("200%", "200%"), ("300%", "300%"), ("Fit", None)]:
            zoom.get_by_role("button", name=label, exact=True).tap()
            expect(zoom.get_by_role("button", name=label, exact=True)).to_have_attribute("aria-pressed", "true")
            if selected:
                assert enlarged.locator("svg").evaluate("e => e.style.width") == selected
        enlarged.get_by_role("button", name="Back to review", exact=True).tap()
        expect(enlarged).to_have_count(0)
        expect(review.get_by_role("button", name="Enlarge close-up", exact=True)).to_be_focused()
        assert_review_visible()
        review.get_by_role("button", name="Can't tell", exact=True).click()
        review.get_by_role("button", name="Review summary", exact=True).click()
        summary = page.get_by_role("region", name="Review summary", exact=True)
        expect(summary).to_contain_text("Document check incomplete")
        expect(summary).to_contain_text("1 of 2 review decisions recorded")
        summary.get_by_role("button", name="Continue review", exact=True).click()
        expect(review.get_by_role("heading", name="Reading 1 of 2", exact=True)).to_be_visible()
        expect(review.get_by_role("button", name="No difference", exact=True)).to_have_attribute("aria-pressed", "false")
        # Resume via the file picker or camera directly from the partial summary.
        # The existing undecided/unclear observations must survive either path.
        review.get_by_role("button", name="Review summary", exact=True).click()
        remaining_photo = camera_paper(page, TEXT, sealed_text[0]["qr"])
        if viewport["width"] == 360:
            with page.expect_file_chooser() as picked:
                summary.get_by_role("button", name="Choose next page", exact=True).tap()
            picked.value.set_files(remaining_photo)
        else:
            summary.get_by_role("button", name="Scan next page", exact=True).tap()
        expect(summary).not_to_contain_text("Document check incomplete", timeout=60000)
        expect(summary).to_contain_text("1 of 2 review decisions recorded")
        expect(summary.get_by_role("button", name="Choose next page", exact=True)).to_have_count(0)
        page.screenshot(path=str(tmp_path / "difference-first.png"))
    finally:
        context.close()

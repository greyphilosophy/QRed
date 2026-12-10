"""Fresh UI sealing must survive optical recovery and normal browser OCR.

These are acceptance requirements, not snapshots of today's OCR mistakes. The
only recognition input is the PDF opened by the user. The raster-only lettering
in the public fixture also prevents native PDF text from hiding unavailable OCR.
"""
import base64
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

import pytest
from playwright.sync_api import expect

from browser_helpers import (
    continue_to_page_review,
    BASE_URL,
    OfflineNetworkGuard,
    choose_layout,
    copy_pdf_without_final_receipt,
    prepare_text_for_offline,
    show_file_inputs,
    show_seal_details,
    stamp_and_save,
    wait_for_offline_resources,
)


from sealing_ocr_helpers import (
    FIXTURES,
    FIXED_TIME,
    PRIVATE_KEY,
    PUBLIC_KEY,
    ROOT,
    _verification_pdf,
    _delivered_sheet_transport_json,
    _review_cards,
    _at_year,
    _observe_verification_raster,
    _save_evidence,
)


@pytest.fixture(scope="module")
def sheet_transport_json():
    # Only the independent Node inspection of identical downloads is shared.
    # Each browser still seals its own PDF and verifies its own comparison copy.
    return lru_cache(maxsize=1)(_delivered_sheet_transport_json)


@pytest.mark.parametrize("layout", ["watermark-sheets", "seal-sheets"], ids=["watermarks", "seal-sheets"])
@pytest.mark.parametrize("changed", [False, True], ids=["unchanged", "changed-year"])
def test_fresh_seal_to_browser_ocr(browser, tmp_path, layout, changed, sheet_transport_json):
    """Exercise PDF.js, canvas, optical QR recovery and worker OCR in the UI."""
    variant = "changed-year" if changed else "unchanged"
    artifacts = Path(os.environ.get("QRED_TEST_ARTIFACT_DIR", tmp_path)) / layout / variant
    artifacts.mkdir(parents=True, exist_ok=True)
    fixture = json.loads((FIXTURES / "manifest.json").read_text())["fixtures"]["clear"]
    source = FIXTURES / fixture["pdf"]
    shutil.copyfile(source, artifacts / "source.pdf")
    diagnostics = {"layout": layout, "variant": variant, "fixture": fixture, "fixedTime": FIXED_TIME,
                   "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest()}
    console_errors = []
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932})
    guard = OfflineNetworkGuard(context)
    page = context.new_page()
    page.on("pageerror", lambda error: console_errors.append(str(error)))
    page.on("console", lambda message: console_errors.append(message.text)
            if message.type == "error" else None)
    try:
        assert diagnostics["sourceSha256"] == fixture["sha256"], (
            "Fixture bytes changed without updating their reviewed manifest")
        page.goto(BASE_URL, wait_until="networkidle")
        # Freeze Date only. Recognition timeouts and retry budgets must run.
        page.clock.set_fixed_time(FIXED_TIME)
        page.get_by_role("button", name="Seal PDF", exact=True).click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
        expect(page.locator(".seal-layout-summary strong")).to_have_text("Watermarks")
        if layout == "seal-sheets":
            choose_layout(page, layout)
            expect(page.locator(".seal-layout-summary strong")).to_have_text("Separate seal pages")
        sealed, result = stamp_and_save(page, source, artifacts / "sealed.pdf")
        diagnostics["sealResult"] = result
        diagnostics["sealingMessage"] = page.locator("#stamp-result").inner_text()
        assert "OCR was unavailable" not in diagnostics["sealingMessage"]
        seal_count = result["total_seals"]
        assert seal_count > 0
        assert len(set(result["seals"])) == seal_count
        signed = json.loads(result["payload_json"])
        for phrase in fixture["graphicPhrases"]:
            assert phrase in signed["content"], "Fresh source OCR lost raster-only lettering"
        assert fixture["year"]["expected"] in signed["content"]
        assert fixture["year"]["observed"] not in signed["content"]

        opened = artifacts / "changed-year.pdf" if changed else artifacts / "ocr-control.pdf"
        if not changed:
            diagnostics["contentComparisonControl"] = copy_pdf_without_final_receipt(sealed, opened)
        diagnostics["outputPdf"] = _verification_pdf(sealed, opened, fixture, changed)
        assert diagnostics["outputPdf"]["width"] == fixture["pageWidth"]
        assert diagnostics["outputPdf"]["height"] == fixture["pageHeight"]
        original_frame = {"width": fixture["pageWidth"] * 2, "height": fixture["pageHeight"] * 2}
        if layout == "seal-sheets":
            transport = diagnostics["deliveredSheet"] = json.loads(sheet_transport_json(sealed.read_bytes()))
            scan = transport["scan"]
            assert scan["failedPages"] == [] and scan["missingPages"] == []
            assert scan["pageCount"] == diagnostics["outputPdf"]["pageCount"] > 1
            assert scan["pagesWithSeals"] == scan["pageCount"] - 1
            assert scan["originalPages"] == [1]
            assert scan["sealCount"] == len(set(transport["seals"])) > 0
            assert all(payload["sheet"] and payload["bundle"] for payload in transport["payloads"])
            assert len(transport["pages"]) == 1
            reference = transport["pages"][0]
            assert reference == {
                "document_id": reference["document_id"], "status": "VALID", "signature_valid": True,
                "metadata_authenticated": True, "content": signed["content"], "key_id": result["key_id"],
                "timestamp": FIXED_TIME, "page_number": 1, "page_count": 1,
            }
            expected_id = reference["document_id"]
            assert transport["originalFrames"] == [{"documentId": expected_id, **original_frame}]
            expected_summary = transport["summary"]
        else:
            assert diagnostics["outputPdf"]["pageCount"] == 1, (
                "This control must exercise on-page watermarks on the original page")
            expected_id = result["document_id"]
            plural = "s" if seal_count != 1 else ""
            expected_summary = f"Found {seal_count} QRed seal{plural} across 1 of 1 PDF pages."

        # Prepare the production offline assets before disabling all networking.
        # No recognized text is injected into the browser or supplied as a hint.
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True)
        show_file_inputs(page)
        show_seal_details(page)
        page.get_by_label("Open issuer public key file", exact=True).set_input_files({
            "name": "public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
        })
        guard.block()
        _observe_verification_raster(page, original_frame)
        page.get_by_label("Open PDF to verify", exact=True).set_input_files(opened)
        status = page.locator('.verification-card > div > [role="status"][aria-live="polite"]')
        expect(status).to_have_text(re.compile(r"^Found "), timeout=90000)
        diagnostics["scanSummary"] = status.inner_text()
        assert diagnostics["scanSummary"] == expected_summary
        recovered = page.locator(".verification-card .verification-result")
        expect(recovered).to_have_count(1)
        expect(recovered.get_by_role("heading", name="Seal authenticated", exact=True)).to_have_count(1)
        expect(recovered).to_contain_text(f"Document: {expected_id}")
        expect(recovered).to_contain_text("Page 1 of 1")
        expect(recovered.locator("pre")).to_have_text(signed["content"])
        expect(recovered.locator("time")).to_have_attribute("datetime", FIXED_TIME)

        continue_to_page_review(page)
        review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
        expect(review.get_by_role("heading", name=re.compile("Seal: authenticated"))).to_be_visible(timeout=30000)
        # The queue only exists once a comparison has completed, so a zero
        # queued/reading count cannot pass before OCR has actually started.
        expect(review.locator(".photo-differences")).to_have_count(1, timeout=90000)
        expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=90000)
        queue = review.locator(".photo-differences")
        diagnostics["reviewCount"] = int(queue.get_attribute("data-count"))
        diagnostics["contentReviewCount"] = int(queue.get_attribute("data-content-count"))
        diagnostics["reviewFrame"] = review.get_by_role(
            "img", name="Page photo being compared with signed text", exact=True
        ).evaluate("""async image => {
            await image.decode();
            return {width: image.naturalWidth, height: image.naturalHeight};
        }""")
        assert diagnostics["reviewFrame"] == original_frame
        diagnostics["reviewCards"] = _review_cards(review)
        guard.assert_quiet()

        if not changed:
            assert diagnostics["reviewCount"] == 0, diagnostics["reviewCards"]
            expect(review.locator(".photo-summary")).to_contain_text(
                "Recognized text matches the signed text")
        else:
            year = fixture["year"]
            candidates = [card for card in diagnostics["reviewCards"]
                          if any(text.startswith("Flagged sealed text:") and year["expected"] in text
                                 for text in card["wording"])
                          and any(text.startswith("Photo reading:") and year["observed"] in text
                                  for text in card["wording"])]
            assert candidates, "The visible 2037→2032 edit needs a specific old/new review finding"
            assert any(_at_year(box, fixture) for card in candidates for box in card["locations"]), (
                "The changed year must be localized at its visible field", candidates)
    except BaseException as error:
        diagnostics["failure"] = repr(error)
        raise
    finally:
        try:
            _save_evidence(page, artifacts, diagnostics, console_errors, guard)
        finally:
            context.close()

"""Freshly sealed PDF photo acceptance and localized altered-text checks."""

import io
import json
import os
import subprocess
import pytest
from playwright.sync_api import expect
from browser_helpers import continue_to_page_review, choose_layout, show_file_inputs
from sealing_ocr_helpers import _at_field, _review_cards
from photo_verification_helpers import (
    PUBLIC_KEY,
    ROOT,
    TEXT,
    review_differences,
)


@pytest.mark.parametrize("layout", ["automatic", "legal-footer"])
def test_real_stamped_pages_separate_markings_and_detect_edits(browser, tmp_path, layout):
    """Use QRed's actual renderer: its pale background and navigation stamp matter."""
    from reportlab.pdfgen import canvas
    from browser_helpers import copy_pdf_without_final_receipt, stamp_and_save, show_file_inputs

    source = io.BytesIO()
    pdf = canvas.Canvas(source, pagesize=(612, 792))
    for _ in range(2):
        pdf.setFont("Helvetica", 24)
        for index, line in enumerate(TEXT.splitlines()):
            pdf.drawString(60, 700 - index * 60, line)
        pdf.showPage()
    pdf.save()
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844})
    page = context.new_page()
    try:
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base, wait_until="networkidle")
        # This exact watermark pattern previously made global-threshold OCR
        # report background glyphs instead of the four unchanged text lines.
        # Fix Date only; camera, decoding and recognition timers still run.
        page.clock.set_fixed_time("2026-11-02T22:28:38.060Z")
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill("txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=")
        choose_layout(page, layout)
        stamped, _ = stamp_and_save(page, {"name": "invoice.pdf", "mimeType": "application/pdf", "buffer": source.getvalue()}, tmp_path / "sealed.pdf")

        for variant in ["unchanged", "changed", "light addition"]:
            if variant == "unchanged":
                # Keep exercising OCR and navigation markings; an intact new
                # download correctly takes the separate exact-file path.
                opened = tmp_path / "unchanged-content-comparison.pdf"
                copy_pdf_without_final_receipt(stamped, opened)
            else:
                opened = tmp_path / (variant.replace(" ", "-") + ".pdf")
                mutation = """
                  import fs from 'node:fs';
                  import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
                  const [source, target, variant] = process.argv.slice(1);
                  const pdf = await PDFDocument.load(fs.readFileSync(source));
                  const page = pdf.getPage(1), offset = page.getHeight() - 792;
                  const font = await pdf.embedFont(StandardFonts.Helvetica);
                  if (variant === 'changed') {
                    const left = 60 + font.widthOfTextAtSize('Payment due ', 24);
                    page.drawRectangle({x:left-2,y:offset+510,width:105,height:38,color:rgb(1,1,1)});
                    page.drawText('Monday',{x:left,y:offset+520,size:24,font,color:rgb(0,0,0)});
                  }
                  const ink = variant === 'changed' ? 0 : .7;
                  const x = 60, y = offset + 430, size = 24;
                  page.drawText('Paid',{x,y,size,font,color:rgb(ink,ink,ink)});
                  fs.writeFileSync(target,await pdf.save());
                  console.log(JSON.stringify({
                    ...page.getSize(),
                    field: [x, page.getHeight() - y - size, font.widthOfTextAtSize('Paid', size), size]
                  }));
                """
                result = subprocess.run(
                    ["node", "--input-type=module", "-e", mutation, str(stamped), str(opened), variant],
                    cwd=ROOT / "frontend", check=True, capture_output=True)
                paid = json.loads(result.stdout)
            page.goto(base, wait_until="networkidle")
            show_file_inputs(page)
            page.get_by_label("Open PDF to verify", exact=True).set_input_files(opened)
            continue_to_page_review(page, timeout=90000)
            expect(page.locator(".page-check-list button")).to_have_count(2, timeout=90000)
            expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=60000)
            page.locator(".page-check-list button").nth(1).click()
            review = page.get_by_role("region", name="Review Page 2 of 2", exact=True)
            if variant == "unchanged":
                expect(review.locator(".page-check-status.unreadable, .page-check-status.error")).to_have_count(0)
                assert review.locator(".photo-differences").get_attribute("data-content-count") == "0"
                page.locator(".page-check-list button").nth(0).click()
                first = page.get_by_role("region", name="Review Page 1 of 2", exact=True)
                assert first.locator(".photo-differences").get_attribute("data-content-count") == "0"
                # OCR may skip the small caption altogether. The user-facing
                # requirement is no false document difference, whether stamp
                # readings need separate review or no stamp text was returned.
                if int(first.locator(".photo-differences").get_attribute("data-count")):
                    expect(first.locator(".review-progress")).to_contain_text("reviewed")
                else:
                    expect(first.locator(".photo-summary")).to_contain_text("Recognized text matches the signed text")
            elif variant == "changed":
                cards = review_differences(review)
                for wording in ["Friday", "Monday", "Paid"]:
                    assert any(wording in card for card in cards)
            else:
                # A contrast fallback must never turn an unreadable light addition
                # into an unqualified agreement. It needs explicit visual review.
                expect(review.locator(".review-progress")).to_contain_text("reviewed")
                # A stamp reading alone can trigger review. Require a marker at
                # the faint ink even when OCR cannot transcribe it exactly.
                cards = _review_cards(review)
                assert any(_at_field(box, paid["field"], paid["width"], paid["height"])
                           for card in cards for box in card["locations"]), (
                    f"No review marker at faint Paid: {paid}, cards={cards}")
            page.screenshot(path=str(tmp_path / (layout + "-" + variant.replace(" ", "-") + ".png")), full_page=True)
    finally:
        context.close()

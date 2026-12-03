"""Fresh UI sealing must survive optical recovery and normal browser OCR.

These are acceptance requirements, not snapshots of today's OCR mistakes. The
only recognition input is the PDF opened by the user. The raster-only lettering
in the public fixture also prevents native PDF text from hiding unavailable OCR.
"""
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
    BASE_URL,
    OfflineNetworkGuard,
    prepare_text_for_offline,
    show_file_inputs,
    show_seal_details,
    stamp_and_save,
    wait_for_offline_resources,
)


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "sealing-ocr"
# Published demonstration keys, also used by the existing browser regressions.
PUBLIC_KEY = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q="
PRIVATE_KEY = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes="
FIXED_TIME = "2026-11-02T22:28:38.060Z"


def _verification_pdf(sealed, destination, fixture, changed):
    """Change visible ink after signing; retain the original QR/signature.

    A small white patch covers only the year field. The underlying native text
    still says 2037, so the edit can only be found from the actual rendered page.
    pdf-lib is already an application dependency; no Python PDF extra is needed.
    """
    script = """
      import fs from 'node:fs';
      import { PDFDocument, rgb } from 'pdf-lib';
      const [source, target, specification, change] = process.argv.slice(1);
      const fixture = JSON.parse(specification);
      const pdf = await PDFDocument.load(fs.readFileSync(source));
      const page = pdf.getPage(0);
      if (change === 'yes') {
        const year = fixture.year;
        const [x, top, width, height] = year.box;
        const font = await pdf.embedFont(year.font);
        page.drawRectangle({x, y: page.getHeight()-top-height, width, height,
          color: rgb(1, 1, 1)});
        page.drawText(year.observed, {x: year.x,
          y: page.getHeight()-year.baselineFromTop, size: year.fontSize,
          font, color: rgb(0, 0, 0)});
        fs.writeFileSync(target, await pdf.save());
      }
      console.log(JSON.stringify({pageCount: pdf.getPageCount(),
        width: page.getWidth(), height: page.getHeight()}));
    """
    process = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(sealed),
         str(destination), json.dumps(fixture), "yes" if changed else "no"],
        cwd=ROOT / "frontend", check=True, capture_output=True, text=True,
        timeout=30,
    )
    return json.loads(process.stdout)


def _review_cards(review):
    """Read the final user review queue, including each actual location marker."""
    queue = review.locator(".photo-differences")
    total = int(queue.get_attribute("data-count"))
    cards = []
    for index in range(total):
        expect(review.locator(".photo-finding-heading")).to_have_text(
            f"Reading {index + 1} of {total}")
        card = review.locator(".photo-differences > ol > li")
        details = card.locator(".review-machine-reading")
        if details.get_attribute("open") is None:
            details.locator("summary").click()
        wording = details.locator(".review-wording").all_inner_texts()
        boxes = card.locator(
            ".difference-thumbnail .difference-location-mark"
        ).evaluate_all("""elements => elements.map(element => {
            const page = element.closest('svg').viewBox.baseVal;
            const value = name => Number(element.getAttribute(name));
            return {x: value('x') / page.width, y: value('y') / page.height,
              width: value('width') / page.width,
              height: value('height') / page.height};
        })""")
        cards.append({"text": card.inner_text(), "wording": wording,
                      "locations": boxes})
        if index + 1 < total:
            review.get_by_role("button", name="Next reading", exact=True).click()
    return cards


def _at_year(box, fixture):
    """Require a useful location at the edited field, not a page-wide warning."""
    x, y, width, height = fixture["year"]["box"]
    x, width = x / fixture["pageWidth"], width / fixture["pageWidth"]
    y, height = y / fixture["pageHeight"], height / fixture["pageHeight"]
    area = box["width"] * box["height"]
    target_area = width * height
    overlap = max(0, min(x + width, box["x"] + box["width"]) - max(x, box["x"])) * max(
        0, min(y + height, box["y"] + box["height"]) - max(y, box["y"]))
    return 0 < area <= target_area * 6 and overlap >= min(area, target_area) * 0.25


def _save_evidence(page, directory, diagnostics, console_errors, guard):
    """Keep evidence on assertion failures as well as successful executions."""
    diagnostics["consoleErrors"] = console_errors
    diagnostics["networkAttempts"] = guard.attempts
    capture_errors = []
    for name, capture in [
        ("screenshot", lambda: page.screenshot(
            path=str(directory / "review.png"), full_page=True, timeout=10000)),
        ("html", lambda: (directory / "page.html").write_text(
            page.content(), encoding="utf-8")),
        ("visible text", lambda: (directory / "page-text.txt").write_text(
            page.locator("body").inner_text(timeout=5000), encoding="utf-8")),
    ]:
        try:
            capture()
        except Exception as error:
            capture_errors.append(f"{name}: {error}")
    if capture_errors:
        diagnostics["captureErrors"] = capture_errors
    (directory / "acceptance.json").write_text(
        json.dumps(diagnostics, indent=2) + "\n", encoding="utf-8")


@pytest.mark.parametrize("changed", [False, True], ids=["unchanged", "changed-year"])
def test_default_watermark_seal_to_browser_ocr(browser, tmp_path, changed):
    """Exercise PDF.js, canvas, optical QR recovery and worker OCR in the UI."""
    variant = "changed-year" if changed else "unchanged"
    artifacts = Path(os.environ.get("QRED_TEST_ARTIFACT_DIR", tmp_path)) / variant
    artifacts.mkdir(parents=True, exist_ok=True)
    fixture = json.loads((FIXTURES / "manifest.json").read_text())["fixtures"]["clear"]
    source = FIXTURES / fixture["pdf"]
    shutil.copyfile(source, artifacts / "source.pdf")
    diagnostics = {"variant": variant, "fixture": fixture, "fixedTime": FIXED_TIME,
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

        opened = artifacts / "changed-year.pdf" if changed else sealed
        diagnostics["outputPdf"] = _verification_pdf(sealed, opened, fixture, changed)
        assert diagnostics["outputPdf"] == {
            "pageCount": 1, "width": fixture["pageWidth"], "height": fixture["pageHeight"],
        }, "This control must exercise on-page watermarks on the original page"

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
        page.get_by_label("Open PDF to verify", exact=True).set_input_files(opened)
        status = page.locator('.verification-card > div > [role="status"][aria-live="polite"]')
        plural = "s" if seal_count != 1 else ""
        expect(status).to_have_text(
            f"Found {seal_count} QRed seal{plural} across 1 of 1 PDF pages.", timeout=90000)
        diagnostics["scanSummary"] = status.inner_text()
        recovered = page.locator(".verification-card .verification-result")
        expect(recovered).to_have_count(1)
        expect(recovered.get_by_role("heading", name="Seal authenticated", exact=True)).to_have_count(1)
        expect(recovered).to_contain_text(f"Document: {result['document_id']}")
        expect(recovered.locator("pre")).to_have_text(signed["content"])
        expect(recovered.locator("time")).to_have_attribute("datetime", FIXED_TIME)

        review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
        expect(review.get_by_role("heading", name=re.compile("Seal: authenticated"))).to_be_visible(timeout=30000)
        # The queue only exists once a comparison has completed, so a zero
        # queued/reading count cannot pass before OCR has actually started.
        expect(review.locator(".photo-differences")).to_have_count(1, timeout=90000)
        expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=90000)
        queue = review.locator(".photo-differences")
        diagnostics["reviewCount"] = int(queue.get_attribute("data-count"))
        diagnostics["contentReviewCount"] = int(queue.get_attribute("data-content-count"))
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

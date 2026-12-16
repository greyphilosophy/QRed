"""Real UI issuance, optical recovery and exact-file verification on both routes.

An actual Tesseract worker-message observer proves that the successful PDF path
does not run recognition. Altered copies keep the original QR records and copied
receipt; they must leave that path and expose the changed year through OCR.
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
    continue_to_page_review,
    BASE_URL, OfflineNetworkGuard, choose_layout,
    show_file_inputs, show_seal_details, stamp_and_save, wait_for_offline_resources,
)
from sealing_ocr_helpers import (
    FIXED_TIME, FIXTURES, PRIVATE_KEY, PUBLIC_KEY, ROOT, _at_year, _review_cards,
    _verification_pdf,
)


def _observe_recognition(page):
    # Observe the real browser transport, including already-created workers.
    # Only the action name is retained; no image/text or timeout is changed.
    page.evaluate("""() => {
        window.__exactPdfOcrActions = [];
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(message, ...args) {
            if (message?.action === 'recognize')
                window.__exactPdfOcrActions.push(message.action);
            return Reflect.apply(send, this, [message, ...args]);
        };
    }""")


def _copy_receipt(original, edited):
    receipt = re.search(
        rb"(?m)^%QRED-FINAL-PDF-1 [A-Za-z0-9_-]+\n(?=startxref\n[1-9][0-9]*\n%%EOF\Z)",
        original.read_bytes(),
    )
    assert receipt, "Fresh download is missing its final-file receipt"
    data = edited.read_bytes()
    trailer = re.search(rb"(?<=\n)startxref\n[1-9][0-9]*\n%%EOF\Z", data)
    assert trailer
    edited.write_bytes(data[:trailer.start()] + receipt.group() + data[trailer.start():])


@pytest.fixture(scope="module", params=["watermark-sheets", "seal-sheets"],
                ids=["watermarks", "seal-sheets"])
def issued_pdf(browser, tmp_path_factory, request):
    """Issue each layout through the product once; each verifier reads it anew."""
    layout = request.param
    directory = tmp_path_factory.mktemp("exact-pdf-" + layout)
    fixture = json.loads((FIXTURES / "manifest.json").read_text())["fixtures"]["clear"]
    source = FIXTURES / fixture["pdf"]
    assert hashlib.sha256(source.read_bytes()).hexdigest() == fixture["sha256"]
    context = browser.new_context(viewport={"width": 430, "height": 932})
    page = context.new_page()
    try:
        page.goto(BASE_URL, wait_until="networkidle")
        page.clock.set_fixed_time(FIXED_TIME)
        page.get_by_role("button", name="Seal PDF", exact=True).click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("Private Key", exact=True).fill(PRIVATE_KEY)
        if layout == "seal-sheets":
            choose_layout(page, layout)
        sealed, result = stamp_and_save(page, source, directory / "sealed.pdf")
        assert "OCR was unavailable" not in page.locator("#stamp-result").inner_text()
        assert b"%QRED-FINAL-PDF-1 " in sealed.read_bytes()
        changed = directory / "changed-year.pdf"
        metadata = _verification_pdf(sealed, changed, fixture, True)
        _copy_receipt(sealed, changed)
        plain = directory / "unsealed.pdf"
        subprocess.run(["node", "--input-type=module", "-e", """
            import fs from 'node:fs';
            import {PDFDocument} from 'pdf-lib';
            const pdf = await PDFDocument.create();
            pdf.addPage([612, 792]).drawText('A different document without seals');
            fs.writeFileSync(process.argv[1], await pdf.save());
        """, str(plain)], cwd=ROOT / "frontend", check=True, timeout=30)
        return {"layout": layout, "sealed": sealed, "changed": changed,
                "plain": plain, "fixture": fixture, "result": result,
                "finalPages": metadata["pageCount"]}
    finally:
        context.close()


@pytest.mark.parametrize("route", ["/", "/verify.htm"], ids=["home", "standalone"])
def test_exact_pdf_skips_ocr_and_replacement_cannot_inherit_success(browser, tmp_path, issued_pdf, route):
    data = issued_pdf
    artifacts = Path(os.environ.get("QRED_TEST_ARTIFACT_DIR", tmp_path)) / "exact-pdf" / data["layout"] / (
        "home" if route == "/" else "standalone")
    artifacts.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(data["sealed"], artifacts / "sealed.pdf")
    shutil.copyfile(data["changed"], artifacts / "changed-year.pdf")
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932},
                                  is_mobile=True, has_touch=True)
    guard = OfflineNetworkGuard(context)
    page = context.new_page()
    page.add_init_script(path=Path(__file__).resolve().parents[1] / "frontend/scripts/level1/observer.js")
    errors, observations = [], {"route": route, "layout": data["layout"]}
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(BASE_URL + route, wait_until="networkidle")
        # The first PDF, including the altered copy that needs OCR, relies on installation alone.
        wait_for_offline_resources(page, pdf=True, photo=True)
        show_file_inputs(page)
        show_seal_details(page)
        page.get_by_label("Open issuer public key file", exact=True).set_input_files({
            "name": "issuer-public-key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
        })
        _observe_recognition(page)
        guard.block()
        file_input = page.get_by_label("Open PDF to verify", exact=True)
        exact = page.get_by_role("region", name="PDF file verification", exact=True)

        file_input.set_input_files(data["sealed"])
        expect(exact).to_have_attribute("data-status", "matched", timeout=90000)
        # Three startup hashes and two verification vectors alone cannot prove
        # that the page signature and the separate PDF receipt used Go.
        operations = page.evaluate("counts")
        assert operations["verify"] >= 4 and operations["digest"] > 3, operations
        assert not any(operations[op] for op in ("generate", "derive", "sign"))
        expect(exact.get_by_role("heading", name="Exact sealed PDF — unchanged", exact=True)).to_be_visible()
        expect(exact.get_by_role("region", name="Signer information", exact=True)).to_contain_text(data["result"]["key_id"])
        expect(page.get_by_role("button", name="Continue to page review", exact=True)).to_have_count(0)
        expect(page.get_by_text(re.compile(r"^Found \d+ QRed seals? across"))).to_have_count(0)
        if data["finalPages"] == 1:
            expect(exact.get_by_role("heading", name="Authenticated PDF · 1 page", exact=True)).to_be_visible()
            expect(exact).not_to_contain_text("seal sheets")
        else:
            expect(exact).to_contain_text("1 original page + 1 seal sheet")
        preview = exact.get_by_role("img", name=f"Authenticated PDF page 1 of {data['finalPages']}", exact=True)
        expect(preview).to_be_visible(timeout=30000)
        dimensions = preview.evaluate("""async image => {
            await image.decode();
            return {width: image.naturalWidth, height: image.naturalHeight};
        }""")
        assert dimensions["width"] > 0 and dimensions["height"] > 0
        expect(page.locator(".photo-differences")).to_have_count(0)
        expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0)
        expect(page.get_by_text(re.compile(r"\b(?:Now photograph the|Photograph original page)\b"))).to_have_count(0)
        with page.expect_download() as download:
            exact.get_by_role("button", name="Download review report (JSON)").click()
        report = json.loads(download.value.path().read_text())
        assert report["exactFile"] and report["review"] == "exact-file"
        assert report["signatureChecksPassed"] == 1 and "pages" not in report
        assert data["result"]["key_id"] not in json.dumps(report)
        observations["unchangedOcrActions"] = page.evaluate("window.__exactPdfOcrActions")
        assert observations["unchangedOcrActions"] == []
        page.screenshot(path=str(artifacts / "exact.png"), full_page=True)

        # No QR callback can be relied on to invalidate a prior success.
        file_input.set_input_files(data["plain"])
        expect(page.get_by_role("heading", name="Exact sealed PDF — unchanged", exact=True)).to_have_count(0)
        expect(exact).to_have_attribute("data-status", "absent", timeout=90000)
        expect(page.get_by_role("region", name="Signer information", exact=True)).to_have_count(0)
        # Reopening the same record must work after that zero-seal replacement.
        file_input.set_input_files(data["sealed"])
        expect(exact).to_have_attribute("data-status", "matched", timeout=90000)
        assert page.evaluate("window.__exactPdfOcrActions") == []

        # Keep every original signed QR record and transplant the old receipt.
        # The prior success must disappear before any content comparison ends.
        file_input.set_input_files(data["changed"])
        expect(page.get_by_role("heading", name="Exact sealed PDF — unchanged", exact=True)).to_have_count(0)
        expect(exact).to_have_attribute("data-status", "invalid", timeout=90000)
        continue_to_page_review(page)
        review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
        expect(review.locator(".photo-differences")).to_have_count(1, timeout=90000)
        expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=90000)
        cards = _review_cards(review)
        year = data["fixture"]["year"]
        candidates = [card for card in cards
                      if any(text.startswith("Flagged sealed text:") and year["expected"] in text
                             for text in card["wording"])
                      and any(text.startswith("Photo reading:") and year["observed"] in text
                              for text in card["wording"])]
        assert candidates, "The edited file needs the actual 2037→2032 finding"
        assert any("Possible hidden PDF text" in card["text"] for card in candidates), cards
        assert any(_at_year(box, data["fixture"]) for card in candidates for box in card["locations"])
        observations["alteredOcrActions"] = page.evaluate("window.__exactPdfOcrActions")
        assert observations["alteredOcrActions"], "Observer must see real recognition on the fallback path"
        observations["changedReviewCount"] = int(review.locator(".photo-differences").get_attribute("data-count"))
        # Reimporting an equivalent key must preserve the actual recorded decision on both routes.
        review.get_by_role("button", name="Difference found", exact=True).click()
        summary = page.get_by_role("region", name="Review summary", exact=True)
        if not summary.is_visible():
            review.get_by_role("button", name="Review summary", exact=True).click()
        expect(summary).to_contain_text("1 of 1 review decisions recorded")
        key_input = page.get_by_label("Open issuer public key file", exact=True)
        key_input.set_input_files({
            "name": "same-issuer.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.rstrip("=").encode(),
        })
        expect(key_input).to_be_enabled()
        expect(summary).to_contain_text("Review finished — discrepancies recorded")
        assert page.evaluate("window.__exactPdfOcrActions") == observations["alteredOcrActions"]
        observations["changedReviews"] = cards
        guard.assert_quiet()
        assert not errors, errors
    except BaseException as error:
        observations["failure"] = repr(error)
        raise
    finally:
        observations["consoleErrors"] = errors
        observations["networkAttempts"] = guard.attempts
        try:
            page.screenshot(path=str(artifacts / "final.png"), full_page=True, timeout=10000)
            (artifacts / "page.html").write_text(page.content(), encoding="utf-8")
            (artifacts / "acceptance.json").write_text(json.dumps(observations, indent=2) + "\n", encoding="utf-8")
        finally:
            context.close()

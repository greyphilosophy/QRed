"""Fictional OCR acceptance fixtures and evidence helpers shared by browser suites."""
import base64
import json
import subprocess

from playwright.sync_api import expect

from fixture_support import ROOT, fixture_path, DEMO_PUBLIC_KEY as PUBLIC_KEY, DEMO_PRIVATE_KEY as PRIVATE_KEY
FIXTURES = fixture_path("sealing-ocr")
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


def _delivered_sheet_transport_json(pdf_bytes):
    """Inspect the downloaded sheet's actual payloads, without feeding the UI.

    The existing sealing hook exposes the page record, whereas a separate sheet
    carries a document bundle with its own transport and page identifiers. This
    independent read supplies expectations only. Chromium still has to recover
    and authenticate the PDF itself, attach its original page, and perform OCR.
    """
    script = """
      import { buffer } from 'node:stream/consumers';
      import { createServer } from 'vite';
      const [publicKey] = process.argv.slice(1);
      const source = await buffer(process.stdin);
      const server = await createServer({logLevel: 'error', server: {middlewareMode: true}});
      try {
        const {scanPdfSeals, pdfScanSummary} = await server.ssrLoadModule('/src/verifier/scanPdf.js');
        const {verifySealCollection} = await server.ssrLoadModule('/src/sealCollection.js');
        const {decodeSeal} = await server.ssrLoadModule('/src/qredVerifier.js');
        const seals = [], originalFrames = [];
        const scan = await scanPdfSeals(new File([source], 'sealed.pdf',
          {type: 'application/pdf'}), {
          onSeal(seal) {seals.push(seal);},
          onOriginalPage(_seal, frame, {documentId}) {
            originalFrames.push({documentId, width: frame.width, height: frame.height});
          },
        });
        const pages = await verifySealCollection(seals, publicKey);
        console.log(JSON.stringify({scan, summary: pdfScanSummary(scan), seals, originalFrames,
          payloads: seals.map(seal => {const value = decodeSeal(seal); return {
            sheet: value.seal_sheet, bundle: value.document_bundle};}),
          pages: pages.map(page => ({document_id: page.document_id, status: page.status,
            signature_valid: page.signature_valid, metadata_authenticated: page.metadata_authenticated,
            content: page.content, key_id: page.key_id, timestamp: page.timestamp,
            page_number: page.page_number, page_count: page.page_count})),
        }));
      } finally {await server.close();}
    """
    process = subprocess.run(
        ["node", "--input-type=module", "-e", script, PUBLIC_KEY],
        cwd=ROOT / "frontend", input=pdf_bytes, capture_output=True, timeout=60,
    )
    assert process.returncode == 0, f"Could not inspect delivered sheet: {process.stderr}"
    return process.stdout.strip().splitlines()[-1]


def _review_cards(review):
    """Read the final user review queue, including each actual location marker."""
    queue = review.locator(".photo-differences")
    total = int(queue.get_attribute("data-count"))
    # A page switch can expose OCR readings before the lazy PDF preview.
    # Sampling the first card then loses its marker while later ones appear.
    if total:
        expect(review.get_by_role("img", name="Page photo being compared with signed text",
                                  exact=True)).to_be_visible()
    cards = []
    for index in range(total):
        expect(review.locator(".photo-finding-heading")).to_have_text(
            f"Reading {index + 1} of {total}")
        card = review.locator(".photo-differences > ol > li")
        details = review.locator(".review-machine-reading")
        diagnostics, wording = "", []
        if details.count():
            if details.get_attribute("open") is None:
                details.get_by_text("Text recognition details", exact=True).click()
            diagnostics = details.inner_text()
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
        cards.append({"text": card.inner_text() + ("\n" + diagnostics if diagnostics else ""), "wording": wording,
                      "locations": boxes})
        if index + 1 < total:
            review.get_by_role("button", name="Next reading", exact=True).click()
    return cards


def _at_year(box, fixture):
    return _at_field(box, fixture["year"]["box"], fixture["pageWidth"], fixture["pageHeight"])


def _at_field(box, field, page_width, page_height):
    """Require a useful location at the edited field, not a page-wide warning."""
    x, y, width, height = field
    x, width = x / page_width, width / page_width
    y, height = y / page_height, height / page_height
    area = box["width"] * box["height"]
    target_area = width * height
    overlap = max(0, min(x + width, box["x"] + box["width"]) - max(x, box["x"])) * max(
        0, min(y + height, box["y"] + box["height"]) - max(y, box["y"]))
    return 0 < area <= target_area * 6 and overlap >= min(area, target_area) * 0.25


def _observe_verification_raster(page, dimensions):
    """Retain the real PDF.js raster without copying it during QR recovery."""
    page.evaluate("""({width, height}) => {
        window.__qredVerificationRaster = null;
        const read = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
            const image = read.apply(this, args);
            if (!window.__qredVerificationRaster && args[0] === 0 && args[1] === 0 &&
                image.width === width && image.height === height) {
                window.__qredVerificationRaster = image;
            }
            return image;
        };
    }""", dimensions)


def _save_verification_raster(page, directory):
    # Encode only after the scan/review has finished. Image acquisition above
    # merely retains the returned object; it does not change scanner deadlines,
    # pixels, sampling, or the result returned to the application.
    encoded = page.evaluate("""() => {
        const image = window.__qredVerificationRaster;
        if (!image) return null;
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        canvas.getContext('2d').putImageData(image, 0, 0);
        return canvas.toDataURL('image/png').split(',')[1];
    }""")
    if encoded:
        (directory / "verification-raster.png").write_bytes(base64.b64decode(encoded))


def _save_evidence(page, directory, diagnostics, console_errors, guard):
    """Keep evidence on assertion failures as well as successful executions."""
    diagnostics["consoleErrors"] = console_errors
    diagnostics["networkAttempts"] = guard.attempts
    capture_errors = []
    for name, capture in [
        ("verification raster", lambda: _save_verification_raster(page, directory)),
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

"""Real OCR accuracy on fictional photographed forms and numeric tables."""

import base64
import io
import json
import os
import re
import subprocess
import pytest
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect
from browser_helpers import continue_to_page_review, OfflineNetworkGuard, show_file_inputs, wait_for_offline_resources
from photo_verification_helpers import (
    PUBLIC_KEY,
    ROOT,
    dated_form_photos,
    signed_pages,
    prepare_reader,
    review_differences,
)


@pytest.fixture(scope="module")
def dispatch_code():
    text = "Dispatch log\nYear 2027\nRoute Aberdeen\nStatus Approved"
    return Image.open(io.BytesIO(base64.b64decode(signed_pages(text, 1)[0]["qr"]))).convert("L")


@pytest.mark.parametrize("angle", [0, 90, 180, 270])
@pytest.mark.parametrize("year", ["2027", "2022"])
def test_landscape_year_at_each_quarter_turn(browser, dispatch_code, year, angle):
    # Rotate the photographed pixels without EXIF assistance. A successful
    # decode alone cannot establish upright OCR or a correctly placed overlay.
    frame = Image.new("L", (2400, 1800), 55)
    draw = ImageDraw.Draw(frame)
    draw.rectangle((160, 96, 2239, 1703), fill=255)
    font = ImageFont.truetype("DejaVuSans.ttf", 54)
    for i, line in enumerate(["Dispatch log", f"Year {year}", "Route Aberdeen", "Status Approved"]):
        draw.text((350, 300 + i * 160), line, font=font, fill=15)
    year_x = 350 + draw.textlength("Year ", font=font)
    frame.paste(dispatch_code, (2100 - dispatch_code.width, 1540 - dispatch_code.height))
    image = io.BytesIO()
    frame.rotate(angle, expand=True).save(image, format="PNG")
    context = browser.new_context(viewport={"width": 390, "height": 844})
    try:
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page = context.new_page()
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"))
        show_file_inputs(page)
        page.locator("#qr-image").set_input_files({
            "name": "dispatch.png", "mimeType": "image/png", "buffer": image.getvalue()})
        continue_to_page_review(page)
        review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
        expect(review.get_by_role("heading", name=re.compile("Seal: authenticated"))).to_be_visible()
        expect(review.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=60000)
        if year == "2027":
            review.get_by_label("Show matching words too").check()
            expect(review.locator(".photo-legend .different")).to_have_text("OCR differences: 0")
            expect(review.locator(".photo-legend .uncertain")).to_have_text("OCR uncertain: 0")
            mark = review.get_by_role("button", name="Matching text: 2027", exact=True)
        else:
            cards = review_differences(review)
            assert any("2027" in card and "2022" in card for card in cards)
            mark = review.get_by_role("button", name="Different or extra text: 2022", exact=True)
            expect(review.locator(".photo-legend .different")).to_have_text("OCR differences: 1")
        expect(mark).to_have_count(1)
        assert review.locator(".photo-stage img").evaluate("img => [img.naturalWidth, img.naturalHeight]") == [2400, 1800]
        x, y = mark.evaluate("r => [r.x.baseVal.value, r.y.baseVal.value]")
        assert year_x - 5 <= x <= year_x + 12 and 455 <= y <= 485
        if angle == 90 and year == "2022":
            review.get_by_role("button", name="Rotate page").click()
            expect(review.locator(".photo-stage img")).to_have_js_property("naturalWidth", 1800, timeout=30000)
    finally:
        context.close()


@pytest.mark.parametrize("path", ["/", "/verify.htm"])
def test_changed_and_erased_digits_on_a_curled_dated_form(browser, dated_form_photos, path):
    base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
    context = browser.new_context(service_workers="allow")
    try:
        guard = OfflineNetworkGuard(context, base)
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page = context.new_page()
        for kind, photo in dated_form_photos.items():
            guard.allow_resources()
            page.goto(base + path, wait_until="networkidle")
            wait_for_offline_resources(page, photo=True)
            if path != "/":
                page.locator("#publicKeyFileInput").set_input_files({
                    "name": "issuer.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode()})
            prepare_reader(page)
            guard.block()
            show_file_inputs(page)
            page.locator("#qr-image" if path == "/" else "#pagePhotoInput").set_input_files(photo)
            continue_to_page_review(page)
            review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
            expect(review.get_by_role("heading", name=re.compile("Seal: authenticated"))).to_be_visible(timeout=30000)
            expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=60000)
            if kind == "original":
                review.get_by_label("Show matching words too").check()
                expect(review.get_by_role("button", name="Matching text: 03-14-27", exact=True)).to_have_count(1)
            else:
                cards = review_differences(review)
                assert any("03-14-27" in card for card in cards)
                printed_date = "03-14-29" if kind == "changed" else "03-14-2"
                assert sum(bool(re.search(r"Photo reading: [^\n]*\b" + printed_date + r"\b", card)) for card in cards) == 1
                assert any(("twice" if kind == "changed" else "29.50") in card for card in cards)
                expect(review.locator(".review-progress")).to_contain_text("reviewed")
            guard.assert_quiet()
    finally:
        context.close()


@pytest.mark.parametrize("shadowed", [False, True], ids=["clear", "warm-watermark"])
def test_scaled_table_recovers_numeric_columns_and_keeps_swapped_amounts_visible(browser, shadowed):
    """Real OCR of a print-scaled table, with authenticated line locations."""
    draw = """async ({swapped = false, qr = null, shadowed = false}) => {
      const canvas = document.createElement('canvas'); canvas.width = 1400; canvas.height = 1800;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#333'; ctx.fillRect(0,0,1400,1800);
      ctx.fillStyle = 'white'; ctx.fillRect(100,100,1200,1600);
      const content = [], boxes = [];
      function line(parts, y, printed = parts) {
        ctx.font = '32px Arial'; ctx.fillStyle = 'black';
        const xs = parts.length === 1 ? [100] : [100,600,900];
        const right = xs.at(-1) + ctx.measureText(parts.at(-1)).width;
        boxes.push({x:xs[0]/1200,y:(y-30)/1600,width:(right-xs[0])/1200,height:40/1600});
        content.push(parts.join(' '));
        ctx.save(); ctx.translate(136,140); ctx.scale(.94,.94);
        printed.forEach((part,i) => ctx.fillText(part,xs[i],y)); ctx.restore();
      }
      line(['Invoice account reference'],130);
      const names = ['Room','Breakfast','Dinner','Parking','Tax','Service','Credit','Balance'];
      names.forEach((name,row) => {
        const parts = [name,(100+row*11)+'.50','0.00'];
        line(parts,250+row*85,swapped && row < 2 ? [name,(row === 0 ? '111' : '100')+'.50','0.00'] : parts);
      });
      line(['Payment due Friday'],1100); line(['Document reference confirmed'],1450);
      if (qr) {
        const image = new Image(); image.src = 'data:image/png;base64,' + qr; await image.decode();
        ctx.save(); ctx.translate(136,140); ctx.scale(.94,.94);
        if (shadowed) {
          ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = .22;
          ctx.imageSmoothingEnabled = false; ctx.drawImage(image,70,70,1060,1460);
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
        }
        ctx.imageSmoothingEnabled = false; ctx.drawImage(image,750,1000,400,400); ctx.restore();
      }
      if (shadowed) {
        const pixels = ctx.getImageData(0,0,1400,1800);
        for (let y=0;y<1800;y++) for (let x=0;x<1400;x++) {
          const offset=(y*1400+x)*4, light=.9-.3*y/1800;
          for (let c=0;c<3;c++) pixels.data[offset+c] *= light * [1,.95,.85][c];
        }
        ctx.putImageData(pixels,0,0);
      }
      return {evidence:{text:content.join('\\n'),width:1200,height:1600,layout:{mode:3,lines:boxes}},
        png:canvas.toDataURL('image/png').split(',')[1]};
    }"""
    context = browser.new_context(service_workers="allow", viewport={"width": 430, "height": 932})
    try:
        context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
        page = context.new_page()
        base = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base, wait_until="networkidle")
        evidence = page.evaluate(draw, {})["evidence"]
        source = """
          import { createServer } from 'vite'; import { PNG } from 'pngjs';
          const server = await createServer({logLevel:'error',server:{middlewareMode:true}});
          const {encodePageEvidence} = await server.ssrLoadModule('/src/pageEvidence.js');
          const {createQRedSeals} = await server.ssrLoadModule('/src/qredSealer.js');
          const {createQRedQrSymbol} = await server.ssrLoadModule('/src/qredQr.js');
          let input = ''; for await (const chunk of process.stdin) input += chunk;
          const evidence = JSON.parse(input);
          const sealed = await createQRedSeals({content:evidence.text,pageEvidence:encodePageEvidence(evidence),
            timestamp:'2026-11-02T12:00:00Z',pageContext:{pageNumber:1,pageCount:1,documentRoot:'cd'.repeat(32)},
            privateKey:'txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=',
            publicKey:'eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q='});
          if (sealed.seals.length !== 1) throw new Error('Test table should fit in one seal');
          const {modules} = createQRedQrSymbol(sealed.seals[0]), size = (modules.size + 8) * 4;
          const image = new PNG({width:size,height:size}); image.data.fill(255);
          for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
            const r=Math.floor(y/4)-4,c=Math.floor(x/4)-4;
            if(r>=0 && c>=0 && r<modules.size && c<modules.size && modules.get(r,c)) {
              const i=(y*size+x)*4; image.data[i]=image.data[i+1]=image.data[i+2]=0;
            }
          }
          console.log(PNG.sync.write(image).toString('base64')); await server.close();
        """
        qr = subprocess.run(["node", "--input-type=module", "-e", source], input=json.dumps(evidence),
                            cwd=ROOT / "frontend", text=True, capture_output=True, check=True).stdout.strip()
        for swapped in [False, True]:
            page.goto(base, wait_until="networkidle")
            photo = page.evaluate(draw, {"swapped": swapped, "qr": qr, "shadowed": shadowed})
            show_file_inputs(page)
            page.locator("#qr-image").set_input_files({"name": "table.png", "mimeType": "image/png",
                                                       "buffer": base64.b64decode(photo["png"])})
            continue_to_page_review(page)
            review = page.get_by_role("region", name="Review Page 1 of 1", exact=True)
            expect(review).to_be_visible(timeout=30000)
            expect(page.locator(".page-check-status.queued, .page-check-status.reading")).to_have_count(0, timeout=60000)
            if swapped:
                cards = review_differences(review)
                assert any("100.50" in card for card in cards)
                assert any("111.50" in card for card in cards)
                expect(review.locator(".review-progress")).to_contain_text("reviewed")
            else:
                differences = review.locator(".photo-differences").inner_text()
                assert differences == "", differences + "\n" + review.locator(".photo-legend").inner_text()
                expect(review.locator(".photo-summary")).to_have_text(
                    re.compile(r"Printed text: (Recognized text matches the signed text|\d+ readings? to review|Some readings need review)"))
    finally:
        context.close()

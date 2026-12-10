"""Shared fictional photo fixtures, OCR review and camera helpers."""

import base64
import io
import json
import math
import os
import re
import subprocess
import zipfile
from pathlib import Path

import pytest
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from playwright.sync_api import expect
from browser_helpers import BASE_URL, choose_layout, start_camera, browse_files, OfflineNetworkGuard, show_file_inputs, prepare_text_for_offline, wait_for_offline_resources, NATIVE_PHOTO_CAMERA_SCRIPT

from fixture_support import ROOT, DEMO_PUBLIC_KEY as PUBLIC_KEY, DEMO_PRIVATE_KEY
TEXT = "Invoice 1042\nAccount 123456\nApproved total 123.45\nPayment due Friday"


def page_image(text, *, scale=1):
    image = Image.new("RGB", (1200 * scale, 1600 * scale), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("DejaVuSans.ttf", 40 * scale)
    for index, line in enumerate(text.splitlines()):
        draw.text((100 * scale, (160 + index * 100) * scale), line, font=font, fill="black")
    output = io.BytesIO()
    image.save(output, format="PNG")
    return {"name": "synthetic-page.png", "mimeType": "image/png", "buffer": output.getvalue()}


def signed_pages(text, count):
    source = """
      import { createServer } from 'vite';
      import { PNG } from 'pngjs';
      const server = await createServer({ logLevel: 'error', server: { middlewareMode: true } });
      const { createQRedSeals } = await server.ssrLoadModule('/src/qredSealer.js');
      const { createQRedQrSymbol } = await server.ssrLoadModule('/src/qredQr.js');
      let input = ''; for await (const chunk of process.stdin) input += chunk;
      const { content, pageCount, privateKey, publicKey } = JSON.parse(input), pages = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const sealed = await createQRedSeals({ content, timestamp: '2026-11-02T12:00:00Z',
        pageContext: { pageNumber, pageCount, documentRoot: 'ab'.repeat(32) },
        privateKey, publicKey });
      const { modules } = createQRedQrSymbol(sealed.seals[0]);
      const size = (modules.size + 8) * 6;
      const image = new PNG({ width: size, height: size }); image.data.fill(255);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const r = Math.floor(y / 6) - 4, c = Math.floor(x / 6) - 4;
        if (r >= 0 && c >= 0 && r < modules.size && c < modules.size && modules.get(r, c)) {
          const i = (y * size + x) * 4; image.data[i] = image.data[i + 1] = image.data[i + 2] = 0;
        }
      }
      pages.push({ seals: sealed.seals, qr: PNG.sync.write(image).toString('base64') });
      }
      console.log(JSON.stringify(pages));
      await server.close();
    """
    result = subprocess.run(["node", "--input-type=module", "-e", source], input=json.dumps({"content": text, "pageCount": count, "privateKey": DEMO_PRIVATE_KEY, "publicKey": PUBLIC_KEY}),
                            cwd=ROOT / "frontend", text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


@pytest.fixture(scope="module")
def sealed_text():
    return signed_pages(TEXT, 2)


@pytest.fixture(scope="module")
def dated_form_photos():
    signed = "Service record\nStart 03-14-27\nAmount 29.50\nStatus Approved"
    qr = Image.open(io.BytesIO(base64.b64decode(signed_pages(signed, 1)[0]["qr"]))).convert("L")
    watermark = qr.point(lambda ink: 224 if ink == 0 else 255).resize((1360, 1780), Image.Resampling.NEAREST)
    font = ImageFont.truetype("DejaVuSans.ttf", 48)
    photos = {}
    for kind, date, amount, status in [("original", "03-14-27", "29.50", "Approved"),
                                       ("changed", "03-14-29", "29.50", "Approved twice"),
                                       ("erased", "03-14-2", "", "Approved")]:
        paper = Image.new("L", (1600, 2100), "white")
        paper.paste(watermark, (120, 175))
        draw = ImageDraw.Draw(paper)
        draw.text((160, 215), "Service record", font=font, fill=32)
        for y, label, value in [(400, "Start", date), (545, "Amount", amount), (695, "Status", status)]:
            draw.text((160, y), label, font=font, fill=32)
            draw.text((480, y), value, font=font, fill=32)
        paper.paste(qr.resize((710, 710), Image.Resampling.NEAREST), (720, 1120))
        frame = Image.new("L", (1920, 2560), 55)
        for x in range(paper.width):
            bend = round(24 * math.sin(math.pi * x / paper.width))
            frame.paste(paper.crop((x, 0, x + 1, paper.height)), (160 + x, 200 + bend))
        image = io.BytesIO()
        frame.save(image, format="JPEG", quality=91)
        photos[kind] = {"name": f"{kind}.jpg", "mimeType": "image/jpeg", "buffer": image.getvalue()}
    return photos


def review_differences(review):
    """Walk the same difference cards the verifier sees, including the last one."""
    cards = []
    forward = review.get_by_role("button", name="Next reading", exact=True)
    position = review.locator(".photo-finding-heading")
    current = review.locator(".photo-differences > ol > li")
    expect(current).to_be_visible(timeout=60000)
    total = int(review.locator(".photo-differences").get_attribute("data-count"))
    for index in range(total):
        expect(position).to_have_text(f"Reading {index + 1} of {total}")
        details = review.locator(".review-machine-reading")
        diagnostics = ""
        if details.count():
            details.get_by_text("Text recognition details", exact=True).click()
            diagnostics = details.inner_text()
            details.get_by_text("Text recognition details", exact=True).click()
        cards.append(current.inner_text() + ("\n" + diagnostics if diagnostics else ""))
        if index + 1 < total:
            forward.click()
    return cards


def open_capture_page(context, path):
    context.route("**/api/keys/default", lambda route: route.fulfill(json={"public_key": PUBLIC_KEY}))
    page = context.new_page()
    page.goto(BASE_URL + path)
    label = "Camera" if path == "/" else "Check document"
    expect(page.get_by_role("button", name=label, exact=True)).to_be_visible()
    if path != "/":
        page.locator("#publicKeyFileInput").set_input_files({
            "name": "key.txt", "mimeType": "text/plain", "buffer": PUBLIC_KEY.encode(),
        })
        expect(page.locator("#publicKeyFileStatus")).to_contain_text("Public key opened")
    return page


def prepare_reader(page):
    prepare_text_for_offline(page)
    expect(page.get_by_role("button", name="Offline text checking ready", exact=True)).to_be_visible(timeout=60000)


def camera_paper(page, text, qr_bytes, *, border=True, blur=0):
    # Render text and QR geometry directly at the native still dimensions.
    # Downsampling this source produces the video preview, never the reverse.
    paper = Image.open(io.BytesIO(page_image(text, scale=2)["buffer"]))
    if qr_bytes:
        qr = Image.open(io.BytesIO(base64.b64decode(qr_bytes))).convert("L")
        qr = qr.point(lambda value: 224 if value < 128 else 255).resize((1800, 1800), Image.Resampling.NEAREST)
        paper.paste(qr.convert("RGB"), (300, 1240))
    if border:
        frame = Image.new("RGB", (2880, 3840), (55, 55, 55))
        frame.paste(paper, (240, 320))
        paper = frame
    if blur:
        paper = paper.filter(ImageFilter.GaussianBlur(blur * 2))
    output = io.BytesIO(); paper.save(output, format="PNG")
    page.evaluate("""async url => {
        const image = new Image(); image.src = url; await image.decode();
        if (!window.__syntheticCameraFrame) {
            const frame = document.createElement('canvas');
            window.__syntheticCameraFrame = frame;
            window.__cameraTracks = [];
            navigator.mediaDevices.getUserMedia = async () => {
                const stream = frame.captureStream(15);
                window.__cameraTracks.push(...stream.getTracks());
                return stream;
            };
            navigator.mediaDevices.enumerateDevices = async () => [];
            // A camera keeps producing frames even while the paper is still.
            setInterval(() => {
                if (window.__syntheticPaper) frame.getContext('2d').drawImage(window.__syntheticPaper, 0, 0, frame.width, frame.height);
            }, 100);
        }
        window.__syntheticNativePhoto = image;
        window.__syntheticPaper = image;
        const frame = window.__syntheticCameraFrame;
        frame.width = image.naturalWidth / 2; frame.height = image.naturalHeight / 2;
        frame.getContext('2d').drawImage(image, 0, 0, frame.width, frame.height);
    }""", "data:image/png;base64," + base64.b64encode(output.getvalue()).decode())
    page.evaluate(NATIVE_PHOTO_CAMERA_SCRIPT)
    return {"name": "synthetic-native-photo.png", "mimeType": "image/png", "buffer": output.getvalue()}


def persistent_state(page):
    return page.evaluate("""async () => ({
        local: {...localStorage}, session: {...sessionStorage},
        databases: (await indexedDB.databases()).map(db => db.name).sort(),
        cache: (await Promise.all((await caches.keys()).map(async name =>
            (await (await caches.open(name)).keys()).map(request => request.url)))).flat().sort()
    })""")

"""Shared fictional PDF fixtures and browser sealing helpers."""

import os
import json
import base64
import subprocess
import sys
import tempfile
import random
import string
import io as pillow_io
from pathlib import Path

import pytest
from playwright.sync_api import Page, expect
from browser_helpers import choose_layout, start_camera, browse_files, show_seal_details, show_file_inputs, stamp_and_save, BASE_URL, NATIVE_PHOTO_CAMERA_SCRIPT
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas as rl_canvas
from PIL import Image

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# The demo key pair used throughout the tests.
# This matches the public demo verification key in the worker.
DEMO_PUBLIC_KEY = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q="

# The demo private key used for sealing in tests.
DEMO_PRIVATE_KEY = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes="

def _open_verification_key(page: Page, key: str):
    """Use the issuer-key file importer, which local seals open after scanning."""
    page.get_by_label("Open issuer public key file", exact=True).set_input_files({
        "name": "issuer-public-key.txt", "mimeType": "text/plain", "buffer": key.encode(),
    })


def make_simple_pdf(path: str) -> bytes:
    """Create a minimal test PDF with text content."""
    buf = pillow_io.BytesIO()
    c = rl_canvas.Canvas(buf, pagesize=letter)
    c.drawString(100, 700, "QRed Parity Test Document")
    c.setFont("Helvetica", 24)
    c.drawString(100, 650, "Testing client-side sealing")
    c.save()
    with open(path, "wb") as f:
        f.write(buf.getvalue())
    return buf.getvalue()


def make_image_only_pdf(path: str) -> bytes:
    """Create a PDF with a raster image (no text)."""
    img_buf = pillow_io.BytesIO()
    img = Image.new("RGB", (200, 200), color=(100, 150, 200))
    img.save(img_buf, format="PNG")
    img_buf.seek(0)

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False, mode="wb") as png_tmp:
        png_tmp.write(img_buf.read())
        png_path = png_tmp.name

    try:
        buf = pillow_io.BytesIO()
        c = rl_canvas.Canvas(buf, pagesize=letter)
        c.drawImage(png_path, x=50, y=50, width=500, height=700, mask="auto")
        c.save()
        with open(path, "wb") as f:
            f.write(buf.getvalue())
        return buf.getvalue()
    finally:
        os.unlink(png_path)


def make_multi_page_pdf(path: str, num_pages: int = 3) -> bytes:
    """Create a multi-page PDF for multi-QR document testing."""
    buf = pillow_io.BytesIO()
    c = rl_canvas.Canvas(buf, pagesize=letter)
    c.drawString(100, 700, "QRed Multi-Page Test Document")
    for i in range(1, num_pages):
        c.showPage()
        c.drawString(100, 700, f"Page {i + 1}")
    c.save()
    with open(path, "wb") as f:
        f.write(buf.getvalue())
    return buf.getvalue()


def make_delivery_records_pdf(path):
    pdf = rl_canvas.Canvas(str(path), pagesize=letter)
    pdf.setFont("Helvetica", 9)
    for i in range(45):
        pdf.drawString(40, 740 - i * 14,
                       f"Item {i + 1}: Received and inspected; quantity {i * 7 + 3}; approved for delivery.")
    pdf.save()


def draw_dense_records_page(pdf):
    """Enough varied text to require two seals even with automatic zlib."""
    rng = random.Random(1042)
    pdf.setFont("Helvetica", 8)
    for i in range(45):
        reference = "".join(rng.choices(string.ascii_letters + string.digits, k=100))
        pdf.drawString(40, 740 - i * 14, f"Record {i + 1}: {reference}")


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def pdf_dir(tmp_path_factory):
    """Create a temporary directory for test PDFs."""
    return tmp_path_factory.mktemp("qred-pdfs")


@pytest.fixture(scope="module")
def simple_pdf_path(pdf_dir):
    """Path to a simple text PDF."""
    path = str(pdf_dir / "simple.pdf")
    make_simple_pdf(path)
    return path


@pytest.fixture(scope="module")
def image_only_pdf_path(pdf_dir):
    """Path to an image-only PDF."""
    path = str(pdf_dir / "image_only.pdf")
    make_image_only_pdf(path)
    return path


@pytest.fixture(scope="module")
def multi_page_pdf_path(pdf_dir):
    """Path to a multi-page PDF."""
    path = str(pdf_dir / "multi_page.pdf")
    make_multi_page_pdf(path)
    return path


# ---------------------------------------------------------------------------
# Helper to upload a file via Playwright and wait for the download
# ---------------------------------------------------------------------------

def _upload_and_seal(page: Page, file_path: str, private_key: str = "", layout: str | None = None):
    """Open the real stamping UI and return its downloaded PDF and result."""
    page.goto(BASE_URL, wait_until="networkidle", timeout=30000)
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    expect(page.get_by_role("button", name="Generate key pair", exact=True)).to_be_enabled()
    page.get_by_label("Private Key", exact=True).fill(private_key or DEMO_PRIVATE_KEY)
    expect(page.get_by_label("Encoding Strategy")).to_have_count(0)
    if layout is not None:
        choose_layout(page, layout)
    saved_path, _ = stamp_and_save(page, file_path)
    return str(saved_path), _extract_seal_result(page)


def _extract_seal_result(page: Page) -> dict:
    page.wait_for_function("window.__lastSealResult", timeout=15000)
    result = page.evaluate("window.__lastSealResult")
    return {
        "seal_type": "QRED", "encoding": result["encoding"],
        "document_id": result["document_id"],
        "seal_count": result.get("estimated_qr_count", result["total_seals"]),
        "seal_strings": result["seals"], "full_result": result,
    }


def _verify_seal(page: Page, seal_payload: str, expected_document_id: str = "", public_key: str = ""):
    """
    Verify a seal by calling the verifier's test API (window.__qredTestVerify),
    which bridges from Playwright's evaluate() to module-scoped verifyQRedSeals().
    
    The seal_payload should be one or more QRED seal strings (URL fragments
    like "QRED3:..."), one per line.

    public_key: the exact public key to use for signature verification.
    Raises AssertionError if any step fails.
    """
    from playwright.sync_api import expect as expect_playwright

    BASE_URL = os.environ.get("QRED_BASE_URL", "http://localhost:3000")

    # Navigate to verifier
    page.goto(f"{BASE_URL}/verifier.html", wait_until="networkidle", timeout=30_000)
    page.wait_for_function("typeof window.__qredTestVerify === 'function'")

    if not seal_payload or seal_payload.strip() == "":
        raise AssertionError("Seal payload is empty — cannot verify without valid seal data")

    # Step 1: Call the test API to run verification via module-scoped verifyQRedSeals()
    result = page.evaluate(
        "(args) => window.__qredTestVerify(args.sealStrings, args.publicKey)",
        {"sealStrings": seal_payload, "publicKey": public_key or ""},
    )

    if isinstance(result, dict) and result.get("status") == "ERROR":
        raise AssertionError(f"Verification error: {result.get('error', 'unknown')}")

    if not result or not isinstance(result, dict):
        raise AssertionError(f"Verification returned unexpected result: {result}")

    status = result.get("status", "")
    status_upper = status.upper().strip()

    # Step 2: Wait for #resultStatus to appear in the DOM (page.evaluate updates DOM asynchronously)
    try:
        show_seal_details(page)
        result_status = page.locator('#resultStatus').first
        expect_playwright(result_status).to_be_visible(timeout=15_000)
        dom_status = result_status.inner_text().strip()
    except Exception:
        dom_status = status  # fallback to JS result if DOM not yet rendered

    # Step 3: Assert only VALID — UNVERIFIED means no public key, INCOMPLETE means missing chunks
    if status_upper == "VALID":
        return True
    else:
        try:
            result_meta = page.locator('#resultMeta').inner_text()
        except Exception:
            result_meta = ""
        try:
            result_content = page.locator('#resultContent').inner_text()
        except Exception:
            result_content = ""
        try:
            body_text = page.locator('body').inner_text()
        except Exception:
            body_text = ""

        raise AssertionError(
            f"Verification returned status '{status}' instead of VALID. "
            f"Result meta: {result_meta[:200]}. "
            f"Result content: {result_content[:200]}. "
            f"Body: {body_text[:500]}"
        )



def _verify_seal_with_seal_strings(page: Page, seal_result: dict, expected_document_id: str = "", public_key: str = ""):
    """
    Verify a seal using the actual seal strings extracted from the seal result.
    
    This is the recommended verification function — it uses the raw seal strings
    (URL fragments) that were generated during sealing, which the verifier can parse.
    
    public_key: the exact public key to use for signature verification.
    Raises AssertionError if any step fails.
    """
    seal_strings = seal_result.get("seal_strings", [])
    if not seal_strings:
        raise AssertionError("No seal strings found in seal result — cannot verify")
    
    # Join all seal strings, one per line
    payload = "\n".join(seal_strings)
    return _verify_seal(page, payload, expected_document_id, public_key)


def _invoice_camera_pixels(damaged=False):
    fixture = Path(__file__).parent / "fixtures" / "compact-qr" / "invoice-footer-300dpi.png"
    pixels = fixture.read_bytes()
    if not damaged:
        return pixels
    with Image.open(pillow_io.BytesIO(pixels)) as image:
        image = image.convert("RGBA")
        damage = json.loads((fixture.parent / "invoice-damage.json").read_text())
        value = damage["value"]
        image.paste((value, value, value, 255), tuple(damage["box"]))
        buffer = pillow_io.BytesIO()
        image.save(buffer, format="PNG")
        return buffer.getvalue()

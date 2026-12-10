"""Offline checks of the actual W3C QR, synthetic print and an altered credential."""
import io
import subprocess

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect

from browser_helpers import (
    BASE_URL, OfflineNetworkGuard, browse_files, prepare_text_for_offline, wait_for_offline_resources,
)
from fixture_support import ROOT, fixture_path


def _altered_birth_year(source):
    """Change 2023 to 2022 in the signed claim, preserving the original signature."""
    with Image.open(source) as image:
        rgba = image.convert("RGBA")
    # The year starts at an odd byte offset in Example 1. Re-encode whole
    # Base45 pairs so every byte outside this date stays exactly as published.
    return subprocess.run(["node", "-e", """
        const pixels = new Uint8ClampedArray(require("node:fs").readFileSync(0));
        const {data} = require("jsqr")(pixels, Number(process.argv[1]), Number(process.argv[2]));
        function pairs(text) {
            const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
            const bytes = Buffer.from(text);
            let result = "";
            for (let i = 0; i < bytes.length; i += 2) {
                const n = bytes.readUInt16BE(i);
                result += alphabet[n % 45] + alphabet[Math.floor(n / 45) % 45] + alphabet[Math.floor(n / 2025)];
            }
            return result;
        }
        const from = pairs("023-10-05T"), to = pairs("022-10-05T");
        const index = data.indexOf(from);
        if (index < 5 || (index - 5) % 3 || index !== data.lastIndexOf(from)) throw Error("Unexpected date encoding");
        const qr = [{data: data.replace(from, to), mode: "alphanumeric"}];
        require("qrcode").toBuffer(qr, {errorCorrectionLevel: "L"}).then(png => process.stdout.write(png));
    """, str(rgba.width), str(rgba.height)], cwd=ROOT / "frontend", input=rgba.tobytes(),
        stdout=subprocess.PIPE, check=True).stdout


def _compare_separate_date(result):
    image = Image.new("RGB", (320, 80), "white")
    ImageDraw.Draw(image).text((160, 40), "2022-10-05", fill="black", anchor="mm",
                               font=ImageFont.truetype("DejaVuSans.ttf", 42))
    png = io.BytesIO()
    image.save(png, format="PNG")
    result.get_by_role("button", name="Check printed birth date").click()
    with result.page.expect_file_chooser() as picker:
        result.get_by_role("button", name="Choose another photo").click()
    picker.value.set_files({
        "name": "date.png", "mimeType": "image/png", "buffer": png.getvalue(),
    })
    expect(result).to_contain_text("separate photo has no verified link")
    area = result.get_by_role("button", name="Mark a date corner")
    bounds = area.bounding_box()
    area.click(position={"x": 2, "y": 2})
    area.click(position={"x": bounds["width"] - 2, "y": bounds["height"] - 2})
    result.get_by_role("button", name="Read selected date").click()
    # Highlight the fourth digit. A text-only assertion would also pass
    # if the first or third 2 were incorrectly highlighted in 2022.
    readings = result.locator(".birth-result span")
    expect(readings).to_have_text(["2023-10-05", "2022-10-05"], timeout=30000)
    marks = readings.locator("mark")
    expect(marks).to_have_text(["3", "2"])
    assert marks.evaluate_all("""marks => marks.map(mark => {
        const before = document.createRange();
        before.selectNodeContents(mark.parentNode);
        before.setEndBefore(mark);
        return before.toString();
    })""") == ["202", "202"]


def test_birth_credential_checks_the_signature_without_trusting_the_issuer(browser):
    source = fixture_path("w3c-birth-certificate", "example-1-qr.gif")
    changed = _altered_birth_year(source)
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        with page.expect_file_chooser() as picker:
            browse_files(page)
        picker.value.set_files(source)
        result = page.get_by_role("region", name="W3C credential check")
        expect(result.get_by_text("Signature matches the key in this QR code.")).to_be_visible(timeout=20000)
        expect(result.get_by_text("Issuer authority unconfirmed")).to_be_visible()
        expect(result.get_by_text("Revocation status unavailable")).to_be_visible()
        expect(result.get_by_text("https://hospital.example/issuer", exact=True)).to_be_visible()
        expect(result.get_by_text("Tim Doe", exact=True)).to_be_visible()
        _compare_separate_date(result)
        date = result.get_by_role("group").filter(has_text="2023-10-05")
        date.get_by_role("button", name="Difference found").click()
        expect(result).to_contain_text("1 different")
        expect(page.locator(".verification-result")).to_have_count(0)
        expect(page.locator("body")).not_to_contain_text("VC1-R")
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(page.locator("body")).not_to_contain_text("Tim Doe")

        with page.expect_file_chooser() as picker:
            browse_files(page)
        picker.value.set_files({"name": "changed.png", "mimeType": "image/png", "buffer": changed})
        expect(result.get_by_role("alert")).to_contain_text("Signature check failed", timeout=20000)
        expect(result.get_by_role("group")).to_have_count(0)
        expect(result).not_to_contain_text("Signature matches")
        expect(page.locator(".verification-result")).to_have_count(0)
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()

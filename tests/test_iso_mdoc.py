"""Exercise the real file picker, issuer signature and signed-element digests offline."""
import base64
import io
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect
from reportlab.pdfgen.canvas import Canvas

from browser_helpers import (
    BASE_URL, NATIVE_PHOTO_CAMERA_SCRIPT, OfflineNetworkGuard, browse_files,
    prepare_text_for_offline, start_camera, wait_for_offline_resources,
)
from fixture_support import fixture_path


def test_mobile_issuer_list_provenance_is_available_offline(browser):
    context = browser.new_context(viewport={"width": 360, "height": 800}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        wait_for_offline_resources(page)
        guard.block()
        page.get_by_role("button", name="About QRed", exact=True).click()
        details = page.locator("details").filter(has_text="Offline issuer list for mobile licenses")
        expect(details.locator("summary")).to_be_visible()
        details.locator("summary").click()
        metadata = Path(__file__).resolve().parents[1] / "frontend/build/registry/universal-verify/release.json"
        release = json.loads(metadata.read_bytes())
        expect(details).to_contain_text(f"Universal Verify v{release['version']}")
        dates = details.locator("time")
        expect(dates).to_have_count(2)
        for index, key in enumerate(("publishedAt", "checkedAt")):
            expect(dates.nth(index)).to_be_visible()
            expect(dates.nth(index)).to_have_attribute("datetime", release[key])
        for name in ("trust-list.json", "release.json", "LICENSE.txt"):
            expect(details.locator(f'a[href="/registry/universal-verify/{name}"]')).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        registry = metadata.parents[1]
        for label, folder, files in (
            ("SMART Health Card issuers", "vci", ["vci_snapshot.json", "vci_snapshot.sig", "vci_snapshot.crt", "release.json"]),
            ("US bank websites", "fdic", ["domains.json", "release.json"]),
            ("Organization domains", "ror", ["domains.json", "release.json"]),
            ("Mobile license signer revocations", "crl", ["lists.json", "release.json"]),
            ("US government domains", "dotgov", ["domains.json", "release.json"]),
            ("State and territory sources for mobile licenses", "state-mdl", ["authorities.json"]),
        ):
            section = page.locator("details").filter(has_text=label)
            section.locator("summary").click()
            for name in files:
                expect(section.locator(f'a[href="/registry/{folder}/{name}"]')).to_be_visible()
            records = json.loads((registry / folder / files[-1]).read_bytes())
            for record in records if isinstance(records, list) else [records]:
                expect(section).to_contain_text(record["sha256"])
                expect(section.locator(f'time[datetime="{record["checkedAt"]}"]').first).to_be_visible()
            if folder == "fdic":
                expect(section).to_contain_text("FDIC BankFind")
                expect(section).to_contain_text("does not verify a bank account")
                expect(section.locator(f'time[datetime="{records["publishedAt"]}"]')).to_be_visible()
            if folder == "ror":
                expect(section).to_contain_text("Research Organization Registry (ROR) v" + records["version"])
                expect(section.locator(f'time[datetime="{records["publishedAt"]}"]')).to_be_visible()
                expect(section.locator(f'a[href="https://zenodo.org/records/{records["record"]}"]')).to_be_visible()
            if folder == "state-mdl":
                for name in ("Illinois Secretary of State", "Ohio Department of Public Safety",
                             "PR Department of Transportation and Public Works"):
                    expect(section.locator("p").filter(has_text=name)).to_contain_text("Publication date unavailable")
            if folder == "crl":
                expect(section).to_contain_text("document signer certificates only")
                lists = json.loads((registry / folder / "lists.json").read_bytes())
                assert lists
                for entry in lists:
                    details = section.locator("p").filter(has_text=entry["issuerSha256"][:12])
                    expect(details).to_contain_text(entry["issuer"])
                    expect(details.locator("a")).to_have_attribute("href", entry["source"])
                    for key in ("thisUpdate", "nextUpdate", "checkedAt"):
                        expect(details.locator(f'time[datetime="{entry[key]}"]').first).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        guard.assert_quiet()
    finally:
        context.close()


def test_import_and_clear_iso_mdoc_offline(browser):
    example = base64.b64decode(fixture_path("iso-mdoc", "annex-d-response.b64").read_bytes())
    assert example.count(b"Doe") == 1
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        # The Annex D credential expired in 2021. Only the clock changes.
        page.clock.set_fixed_time(datetime(2021, 1, 1, tzinfo=timezone.utc))
        page.goto(BASE_URL, wait_until="networkidle")
        wait_for_offline_resources(page)
        guard.block()
        result = page.get_by_role("region", name="ISO mdoc check")

        def open_file(data):
            with page.expect_file_chooser() as picker:
                browse_files(page)
            picker.value.set_files({"name": "presentation.mdoc", "mimeType": "application/cbor", "buffer": data})

        open_file(example)
        expect(result.get_by_role("heading", name="Issuer signature verified")).to_be_visible()
        expect(result).to_contain_text("Issuer authority unknown")
        expect(result).not_to_contain_text("Universal Verify")
        result.locator("summary").filter(has_text="Disclosed fields").click()
        expect(result.get_by_text("Doe", exact=True)).to_be_visible()
        expect(result).to_contain_text("family_name")
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(page.locator("body")).not_to_contain_text("Doe")

        open_file(example.replace(b"Doe", b"Poe"))
        expect(result.get_by_role("alert")).to_be_visible()
        expect(result).not_to_contain_text("Poe")
        expect(result).not_to_contain_text("Issuer signature verified")
        expect(result).not_to_contain_text("Universal Verify")
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()


def test_compare_separate_paper_and_mdoc_offline(browser):
    example = base64.b64decode(fixture_path("iso-mdoc", "annex-d-response.b64").read_bytes())
    mdoc = {"name": "presentation.mdoc", "mimeType": "application/cbor", "buffer": example}
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.clock.set_fixed_time(datetime(2021, 1, 1, tzinfo=timezone.utc))
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True, photo=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        page_image = Image.new("RGB", (1100, 800), "white")
        draw = ImageDraw.Draw(page_image)
        font = ImageFont.truetype("DejaVuSans.ttf", 40)
        def lines(year):
            return ["Surname: Doe", "Date of issue: " + year + "-10-20",
                    "Expiry date: 2024-10-20", "Document number: 123456789"]
        for index, line in enumerate(lines("2019")):
            draw.text((70, 80 + index * 130), line, font=font, fill="black")
        png = io.BytesIO()
        page_image.save(png, format="PNG")
        photo = {"name": "original.png", "mimeType": "image/png", "buffer": png.getvalue()}
        with page.expect_file_chooser() as picker:
            browse_files(page)
        picker.value.set_files([])
        paired = page.get_by_label("Open an mdoc and paper together")
        expect(paired).to_be_visible()
        paired.set_input_files([photo, mdoc])
        result = page.get_by_role("region", name="ISO mdoc check")
        expect(result.get_by_role("region", name="Review summary")).to_contain_text(
            "4 of 4 fields matched by OCR", timeout=60000)
        expect(result).to_contain_text("2 disclosed fields have no printed text value")
        expect(result).to_contain_text("Issuer authority unknown")

        pdf = io.BytesIO()
        document = Canvas(pdf, pagesize=(540, 720))
        for year in ["2018", "2019"]:
            document.setFont("Helvetica", 20)
            for index, line in enumerate(lines(year)):
                document.drawString(38, 620 - index * 100, line)
            document.showPage()
        document.save()
        with page.expect_file_chooser() as picker:
            result.get_by_role("button", name="Replace page photo or PDF").click()
        picker.value.set_files({"name": "pages.pdf", "mimeType": "application/pdf", "buffer": pdf.getvalue()})
        expect(result.locator(".review-reading mark")).to_have_text(["9", "8"], timeout=60000)
        expect(result.locator(".birth-observed")).to_contain_text("2018-10-20")
        result.get_by_role("button", name="Difference found", exact=True).click()
        expect(result).to_contain_text("1 of 1 fields reviewed · 1 different")
        result.get_by_role("button", name="Next PDF page").click()
        expect(result.get_by_role("region", name="Review summary")).to_contain_text(
            "4 of 4 fields matched by OCR", timeout=60000)
        # Returning to the changed page must retain its decision while the clean page stays independent.
        result.get_by_role("button", name="Previous PDF page").click()
        summary = result.get_by_role("region", name="Review summary")
        expect(summary).to_contain_text("1 of 1 fields reviewed · 1 different", timeout=60000)
        expect(summary).to_contain_text("Page 1 of 2")
        result.get_by_role("button", name="Revisit readings").click()
        expect(result.get_by_role("button", name="Difference found", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(result.locator(".review-reading mark")).to_have_text(["9", "8"])
        result.get_by_role("button", name="Remove paper").click()
        expect(result).to_contain_text("Printed fields have not been checked")
        expect(result.get_by_role("region", name="Review summary")).to_have_count(0)
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        with page.expect_file_chooser() as picker:
            browse_files(page)
        picker.value.set_files(photo)
        page.get_by_label("Compare this paper with an mdoc").set_input_files(mdoc)
        expect(result.get_by_role("region", name="Review summary")).to_contain_text(
            "4 of 4 fields matched by OCR", timeout=60000)
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        with page.expect_file_chooser() as picker:
            browse_files(page)
        picker.value.set_files([])
        paired.set_input_files([{**mdoc, "buffer": example.replace(b"Doe", b"Poe")}, photo])
        expect(result.get_by_role("alert")).to_be_visible()
        expect(result.get_by_role("region", name="Compare with paper")).to_have_count(0)
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()


def wallet(script, data=""):
    return subprocess.check_output(
        ["node", "--input-type=module", "-e",
         "import { uri, walletReply } from './src/testSupport/nearbyWallet.js';" + script],
        cwd=Path(__file__).resolve().parents[1] / "frontend", input=data, text=True).strip()


def engagement_qr():
    return wallet("import QRCode from 'qrcode'; console.log(await QRCode.toDataURL(uri, {scale: 28}));")


def test_wallet_qr_requires_browser_support_and_cancels_on_clear(browser):
    png = base64.b64decode(engagement_qr().split(",")[1])
    context = browser.new_context()
    try:
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        result = page.get_by_role("region", name="ISO mdoc check")
        connect = page.get_by_role("button", name="Connect to wallet")

        def open_qr():
            with page.expect_file_chooser() as picker:
                browse_files(page)
            picker.value.set_files({"name": "engagement.png", "mimeType": "image/png", "buffer": png})

        page.evaluate("Object.defineProperty(navigator, 'bluetooth', {value: undefined, configurable: true})")
        open_qr()
        expect(result).to_contain_text("This browser cannot connect", timeout=20000)
        expect(connect).to_have_count(0)
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        page.evaluate("""() => {
            const bluetooth = { requestDevice: () => new Promise(resolve => {
                window.respond = () => resolve({gatt: {connect() { window.connected = true; }}});
            }) };
            Object.defineProperty(navigator, 'bluetooth', { value: bluetooth });
        }""")
        open_qr()
        page.get_by_role("checkbox", name="Given name").check(timeout=20000)
        connect.click()
        expect(result).to_contain_text("Select the nearby wallet")
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        expect(page.get_by_role("heading", name="Check document")).to_be_visible()
        page.evaluate("respond()")
        expect(result).to_have_count(0)
        assert not page.evaluate("window.connected")
    finally:
        context.close()


def test_camera_requests_only_selected_mobile_license_fields_over_bluetooth(browser):
    """Decode synthetic QR pixels and verify the encrypted fictional wallet reply offline over simulated GATT."""
    qr = engagement_qr()
    requested = []

    def exchange(parts):
        answer = json.loads(wallet("""
            import { readFileSync } from 'node:fs';
            const { bytes, fields } = walletReply(Uint8Array.from(JSON.parse(readFileSync(0))));
            console.log(JSON.stringify({ bytes: [...bytes], fields }));
        """, json.dumps(parts)))
        requested.append(answer["fields"])
        return answer["bytes"]

    context = browser.new_context(viewport={"width": 360, "height": 800}, is_mobile=True)
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.clock.set_fixed_time(datetime(2021, 1, 1, tzinfo=timezone.utc))
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, photo=True)
        page.get_by_role("button", name="QRed home").click()
        guard.block()
        page.expose_function("walletReply", exchange)
        page.evaluate(NATIVE_PHOTO_CAMERA_SCRIPT)
        page.evaluate("""async url => {
            const image = new Image();
            image.src = url;
            await image.decode();
            const still = document.createElement("canvas");
            still.width = 2400; still.height = 3200;
            const ctx = still.getContext("2d");
            ctx.fillStyle = "white"; ctx.fillRect(0, 0, still.width, still.height);
            ctx.drawImage(image, (2400 - image.width)/2, (3200 - image.height)/2);
            window.__syntheticNativePhoto = still;
            navigator.mediaDevices.enumerateDevices = async () => [];
            navigator.mediaDevices.getUserMedia = async () => {
                const preview = document.createElement("canvas");
                preview.width = 720; preview.height = 960;
                const stream = preview.captureStream(10);
                window.cameraTrack = stream.getVideoTracks()[0];
                window.timer = setInterval(() => preview.getContext("2d").fillRect(0, 0, 720, 960), 100);
                return stream;
            };
            window.choices = [];
            window.states = [];
            const device = new EventTarget();
            const state = new EventTarget(), receive = new EventTarget();
            state.startNotifications = receive.startNotifications = async () => {};
            state.stopNotifications = receive.stopNotifications = async () => {};
            state.writeValueWithoutResponse = async data => states.push(...data);
            const parts = [];
            const send = { async writeValueWithoutResponse(packet) {
                parts.push(...packet.slice(1));
                if (packet[0] === 1) return;
                const reply = await walletReply(parts);
                for (let i = 0; i < reply.length; i += 19) {
                    const chunk = Uint8Array.of(Number(i + 19 < reply.length), ...reply.slice(i, i + 19));
                    receive.value = new DataView(chunk.buffer);
                    receive.dispatchEvent(new Event("characteristicvaluechanged"));
                }
            }};
            device.gatt = { connected: false,
                async connect() { this.connected = true; return this; },
                disconnect() { this.connected = false; window.disconnected = true; },
                async getPrimaryService(id) {
                    if (id !== "45efef74-2b2c-4837-a9a3-b0e1d05a6917") throw Error("service");
                    return { async getCharacteristic(uuid) {
                        return [null, state, send, receive][parseInt(uuid.slice(0, 8), 16)];
                    }};
                }
            };
            Object.defineProperty(navigator, "bluetooth", {value: { async requestDevice(options) {
                choices.push(options); return device;
            }}});
        }""", qr)
        start_camera(page)
        page.get_by_role("button", name="Capture now", exact=True).click()
        connect = page.get_by_role("button", name="Connect to wallet")
        expect(connect).to_be_visible(timeout=20000)
        expect(connect).to_be_disabled()
        assert page.evaluate("clearInterval(timer); cameraTrack.readyState") == "ended"
        assert page.evaluate("choices.length") == 0
        page.get_by_role("checkbox", name="Family name").check()
        page.get_by_role("checkbox", name="Date of issue").check()
        connect.click()
        result = page.get_by_role("region", name="ISO mdoc check")
        expect(result).to_contain_text("Issuer signature verified", timeout=15000)
        expect(result).to_contain_text("Issuer authority unknown")
        expect(result).to_contain_text("wallet proved possession")
        expect(result).not_to_contain_text("Age 18 or older")
        assert page.evaluate("choices") == [{"filters": [{"services": ["45efef74-2b2c-4837-a9a3-b0e1d05a6917"]}]}]
        assert page.evaluate("states") == [1, 2]
        assert page.evaluate("disconnected")
        assert len(requested) == 1 and sorted(requested[0]) == [["family_name", False], ["issue_date", False]]
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        image = Image.new("RGB", (1100, 800), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.truetype("DejaVuSans.ttf", 40)
        draw.text((70, 80), "Surname: Doe", font=font, fill="black")
        draw.text((70, 210), "Date of issue: 2018-10-20", font=font, fill="black")
        png = io.BytesIO()
        image.save(png, format="PNG")
        result.get_by_label("Paper document to compare").set_input_files(
            {"name": "altered.png", "mimeType": "image/png", "buffer": png.getvalue()})
        expect(result.locator(".review-reading mark")).to_have_text(["9", "8"], timeout=60000)
        result.get_by_role("button", name="Difference found", exact=True).click()
        expect(result).to_contain_text("1 of 1 fields reviewed · 1 different")
        page.get_by_role("button", name="Finish & clear", exact=True).first.click()
        expect(page.get_by_role("heading", name="Check document")).to_be_visible()
        expect(result).to_have_count(0)
        guard.assert_quiet()
    finally:
        context.close()

"""Browser camera frame recovery and continuous seal collection."""

import os
import json
import base64
import subprocess
import pytest
from playwright.sync_api import Page, expect
from browser_helpers import start_camera, show_seal_details, NATIVE_PHOTO_CAMERA_SCRIPT
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas as rl_canvas
from PIL import Image
from deployment_helpers import (
    DEMO_PRIVATE_KEY,
    DEMO_PUBLIC_KEY,
    _invoice_camera_pixels,
    _open_verification_key,
    _upload_and_seal,
    draw_dense_records_page,
)


class TestCameraFrameScanning:
    """Exercise video framing and native-photo decoding with synthetic pixels.

    These cover framing and verification, not physical focus, glare, or moire.
    Rendering synthetic QR geometry larger is not recovery of optical evidence.
    """

    @pytest.mark.parametrize("damaged", [False, True], ids=["clean", "damaged-byte-header"])
    @pytest.mark.parametrize("manual", [False, True], ids=["automatic", "scan-photo"])
    @pytest.mark.parametrize("width,height,left,top,size", [
        (720, 1280, 90, 180, 540),
        (1280, 720, 90, 30, 660),
    ], ids=["portrait", "landscape"])
    def test_verifies_seal_outside_center_crop(self, page: Page, manual, width, height, left, top, size, damaged):
        camera = {
            "image": "data:image/png;base64," + base64.b64encode(_invoice_camera_pixels(damaged)).decode("ascii"),
            "width": width, "height": height, "left": left, "top": top, "size": size, "manual": manual,
        }
        page.set_viewport_size({"width": 390, "height": 844} if width < height else {"width": 1280, "height": 800})
        page.add_init_script("(" + NATIVE_PHOTO_CAMERA_SCRIPT + ")()")
        page.add_init_script("""
        (() => {
            const camera = CAMERA_FIXTURE;
            // Freeze the scanner's cooldown clock for the button case, so
            // only Capture now can produce the result after the blank frame.
            if (camera.manual) performance.now = () => 1000;
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
                enumerateDevices: async () => [],
                getUserMedia: async () => {
                    const image = new Image();
                    image.src = camera.image;
                    await image.decode();
                    const canvas = document.createElement('canvas');
                    canvas.width = camera.width;
                    canvas.height = camera.height;
                    const context = canvas.getContext('2d');
                    const still = document.createElement('canvas');
                    still.width = camera.width * 3; still.height = camera.height * 3;
                    window.__syntheticNativePhoto = still;
                    const full = still.getContext('2d'); full.scale(3, 3);
                    full.fillStyle = 'white'; full.fillRect(0, 0, camera.width, camera.height);
                    context.drawImage(still, 0, 0, canvas.width, canvas.height);
                    const stream = canvas.captureStream(10);
                    setInterval(() => context.drawImage(still, 0, 0, canvas.width, canvas.height), 100);
                    window.showCameraSeal = () => {
                        full.fillStyle = '#373737';
                        full.fillRect(0, 0, canvas.width, canvas.height);
                        full.fillStyle = 'white';
                        full.fillRect(canvas.width * .04, canvas.height * .04, canvas.width * .92, canvas.height * .92);
                        // Crop the existing PDF fixture with its quiet zone,
                        // then put its corners beyond the old center 50% ROI.
                        full.imageSmoothingEnabled = false;
                        full.drawImage(image, 75, 0, 825, 825, camera.left, camera.top, camera.size, camera.size);
                        context.drawImage(still, 0, 0, canvas.width, canvas.height);
                        stream.getVideoTracks()[0].requestFrame();
                    };
                    return stream;
                },
            }});
        })();
        """.replace("CAMERA_FIXTURE", json.dumps(camera)))
        page.goto(os.environ.get("QRED_BASE_URL", "http://localhost:3000"))
        start_camera(page)
        page.wait_for_function("""() => {
            const video = document.querySelector('.ar-camera video');
            return video?.readyState >= 2 && video.videoWidth > 0;
        }""")
        page.locator(".ar-camera video").scroll_into_view_if_needed()
        page.evaluate("window.showCameraSeal()")
        if manual:
            page.wait_for_function("""({ left, top, size }) => {
                const video = document.querySelector('.ar-camera video');
                const canvas = document.createElement('canvas');
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                const context = canvas.getContext('2d');
                context.drawImage(video, 0, 0);
                // Wait for ink inside the QR region, not the newly added dark
                // desk: a streamed canvas can display that background first.
                return context.getImageData(left, top, size, size).data.some((value, i) => i % 4 !== 3 && value < 128);
            }""", arg={"left": left, "top": top, "size": size}, timeout=5000)
            page.get_by_role("button", name="Capture now", exact=True).click()
        # Wait for completed capture to enter the check view before opening
        # details; leaving the camera early would cancel the native decode.
        expect(page.locator('[data-qred-view="check"]')).to_be_visible(timeout=30000)
        expect(page.locator(".ar-camera video")).to_have_count(0)
        show_seal_details(page)
        # Both paths must decode a native still, never the preview frame.
        assert 1 <= page.evaluate("__syntheticStillRequests.length") <= 3
        assert page.evaluate("__syntheticStillRequests[0]") == {
            "fillLightMode": "off", "imageWidth": width * 3, "imageHeight": height * 3,
        }
        _open_verification_key(page, DEMO_PUBLIC_KEY)
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible()
        expect(page.locator(".verification-result pre")).to_contain_text("Approved total: $123.45")


@pytest.fixture(scope="module")
def delivery_frames(browser, tmp_path_factory):
    """Share only the serialized footer images. Each route gets a fresh camera and verifier."""
    tmp_path = tmp_path_factory.mktemp("delivery")
    with browser.new_context() as issuer:
        page = issuer.new_page()
        source = tmp_path / "two-page-delivery.pdf"
        pdf = rl_canvas.Canvas(str(source), pagesize=letter)
        draw_dense_records_page(pdf)
        pdf.showPage()
        pdf.drawString(40, 740, "Final delivery page. All items received.")
        pdf.save()
        stamped, result = _upload_and_seal(page, str(source), private_key=DEMO_PRIVATE_KEY, layout="legal-footer")
        assert result["full_result"]["total_seals"] == 2  # First page; the short second page needs one.
        frames = []
        for index, (page_number, column) in enumerate([(2, 0), (1, 1), (1, 0)]):
            target = tmp_path / f"continuous-{index}"
            subprocess.run(["pdftoppm", "-f", str(page_number), "-singlefile", "-r", "1000",
                            "-x", str(round((18 + column * 208) * 1000 / 72)), "-y", "11000",
                            "-W", "2750", "-H", "2750", "-png", stamped, str(target)],
                           check=True, capture_output=True)
            frames.append("data:image/png;base64," + base64.b64encode(target.with_suffix(".png").read_bytes()).decode("ascii"))
        return json.dumps(frames)


class TestContinuousSealScanning:
    @pytest.mark.parametrize("route", ["/", "/verifier.html"], ids=["homepage", "standalone"])
    def test_collects_out_of_order_pieces_and_pages_without_restarting_camera(self, page: Page, delivery_frames, route):
        page.add_init_script("(" + NATIVE_PHOTO_CAMERA_SCRIPT + ")()")
        page.add_init_script("""
        (() => {
            const frames = FRAMES;
            window.cameraOpenCount = 0;
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
                enumerateDevices: async () => [],
                getUserMedia: async () => {
                    window.cameraOpenCount++;
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 550;
                    const context = canvas.getContext('2d');
                    context.fillStyle = 'white';
                    context.fillRect(0, 0, 550, 550);
                    const stream = canvas.captureStream(10);
                    window.cameraStream = stream;
                    window.showSealFrame = async index => {
                        const image = new Image();
                        image.src = frames[index];
                        await image.decode();
                        context.fillStyle = 'white';
                        context.fillRect(0, 0, 550, 550);
                        // Native still pixels come from a fresh high-resolution
                        // PDF render; only the camera preview is downsampled.
                        window.__syntheticNativePhoto = image;
                        context.drawImage(image, 0, 0, 550, 550);
                        const displayed = new Promise(resolve => document.querySelector('video').requestVideoFrameCallback(resolve));
                        stream.getVideoTracks()[0].requestFrame();
                        await displayed;
                    };
                    return stream;
                },
            }});
        })();
        """.replace("FRAMES", delivery_frames))
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base_url + route, wait_until="networkidle")
        start_camera(page)
        page.wait_for_function("document.querySelector('video')?.readyState >= 2")
        page.locator("video").first.scroll_into_view_if_needed()
        progress = page.locator(".ar-collection-progress" if route == "/" else "#statusText")
        page.evaluate("window.showSealFrame(0)")
        # These are intentional high-resolution footer close-ups. The manual
        # override skips framing guidance, but still requires a native photo.
        page.get_by_role("button", name="Capture now", exact=True).click()
        _open_verification_key(page, DEMO_PUBLIC_KEY)
        expect(progress).to_contain_text("1 of 2 pages collected", timeout=20000)
        # Repeated camera frames must not add duplicate pieces or stop the stream.
        page.wait_for_timeout(400)
        expect(progress).to_contain_text("1 of 2 pages collected")
        assert page.evaluate("window.cameraStream.getTracks().every(track => track.readyState === 'live')")
        page.evaluate("window.showSealFrame(1)")
        page.get_by_role("button", name="Capture now", exact=True).click()
        expect(progress).to_contain_text("1 of 2 QR seals", timeout=20000)
        assert page.evaluate("window.cameraOpenCount") == 1
        page.evaluate("window.showSealFrame(2)")
        page.get_by_role("button", name="Capture now", exact=True).click()
        summary = page.locator(".verification-card .collection-progress" if route == "/" else "#resultMeta .collection-progress")
        expect(summary).to_have_text("All 2 pages collected.", timeout=20000)
        page.wait_for_function("window.cameraStream.getTracks().every(track => track.readyState === 'ended')")
        assert page.evaluate("window.cameraOpenCount") == 1
        assert 3 <= page.evaluate("__syntheticStillRequests.length") <= 9
        results = page.locator(".verification-card .verification-result" if route == "/" else "#resultContent .verification-result")
        expect(results).to_have_count(2)
        expect(results.nth(0)).to_contain_text("Record 45:")
        expect(results.nth(1)).to_contain_text("Final delivery page.")
        if route == "/":
            show_seal_details(page)
            expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_have_count(2)
            # Clearing resets duplicate suppression as well as collected results.
            page.get_by_role("button", name="Finish & clear", exact=True).click()
            start_camera(page)
            page.wait_for_function("window.cameraOpenCount === 2 && document.querySelector('video')?.readyState >= 2")
            page.locator("video").first.scroll_into_view_if_needed()
            page.evaluate("window.showSealFrame(0)")
            page.get_by_role("button", name="Capture now", exact=True).click()
            expect(progress).to_contain_text("1 of 2 pages collected", timeout=20000)
        else:
            expect(page.locator("#resultStatus")).to_have_text("Seal authenticated")

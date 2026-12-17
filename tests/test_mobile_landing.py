"""Mobile entry points and progress remain visible during real QRed workflows."""

from pathlib import Path
import pytest
from playwright.sync_api import expect
from browser_helpers import BASE_URL, choose_layout


@pytest.mark.parametrize("width,height", [
    (320, 568),  # compact phone
    (360, 640),
    (393, 700),  # phone with browser chrome visible
    (430, 932),  # tall phone
])
def test_mobile_shows_scan_and_stamp_without_scrolling(page, width, height):
    page.add_init_script("Object.defineProperty(navigator, 'userAgentData', {value: {mobile: true}, configurable: true})")
    page.set_viewport_size({"width": width, "height": height})
    page.goto(BASE_URL)

    expect(page.get_by_role("heading", name="Check document", exact=True)).to_be_visible()
    brand = page.get_by_role("button", name="QRed home")
    expect(brand.get_by_text("QRed", exact=True)).to_be_visible()
    expect(brand.get_by_text("Document sealing & verification", exact=True)).to_be_visible()
    logo = brand.locator("img")
    expect(logo).to_be_visible()
    expect(logo).to_have_js_property("naturalWidth", 64)
    expect(page.locator('link[rel="icon"]')).to_have_attribute("href", logo.get_attribute("src"))
    expect(page.get_by_text("Your browser checks the seal. No sign-in needed.", exact=True)).to_be_visible()
    expect(page.get_by_text("Use airplane mode for extra security", exact=True)).to_be_visible()
    expect(page.locator('[data-qred-view="home"]').get_by_text("Files stay on this device.", exact=True)).to_have_count(0)
    scan = page.get_by_role("button", name="Camera", exact=True)
    files = page.get_by_role("button", name="File", exact=True)
    stamp = page.get_by_role("button", name="Seal PDF")
    example = page.get_by_role("button", name="What if a date changes? Try an example", exact=True)
    expect(scan).to_be_visible()
    expect(stamp).to_be_visible()
    home = page.locator('[data-qred-view="home"]')
    expect(home.get_by_text("More options", exact=True)).to_have_count(0)
    expect(home.get_by_text("Use issuer public key", exact=True)).to_have_count(0)
    expect(home.locator('input[type="file"]')).to_have_count(0)
    expect(stamp.locator("img")).to_have_attribute("src", logo.get_attribute("src"))
    expect(example).to_be_visible()
    build_version = page.locator(".qred-home-footer .qred-build-version")
    expect(build_version).to_be_visible()

    # A visible button can still be cut off below the browser viewport;
    # require the entire touch target to fit without scrolling.
    viewport_height = page.evaluate("window.visualViewport?.height ?? window.innerHeight")
    document_height = page.evaluate("document.documentElement.scrollHeight")
    assert document_height <= viewport_height, (width, height, document_height, viewport_height)
    scan_box = scan.bounding_box()
    stamp_box = stamp.bounding_box()
    project_links = page.get_by_role("navigation", name="Project information").get_by_role("link")
    expect(project_links).to_have_text(["Privacy", "Security", "GitHub", "Contact"])
    version_box = build_version.bounding_box()
    assert version_box is not None and version_box["y"] >= 0
    assert version_box["y"] + version_box["height"] <= viewport_height, (width, height, version_box)
    for button_box in (scan_box, files.bounding_box(), stamp_box, example.bounding_box(),
                       *(link.bounding_box() for link in project_links.all()),
                       *(link.bounding_box() for link in build_version.get_by_role("link").all())):
        assert button_box is not None
        assert button_box["y"] >= 0, (width, height, button_box)
        assert button_box["y"] + button_box["height"] <= viewport_height, (
            width, height, viewport_height, button_box
        )
        assert button_box["height"] >= 44

    # Opening the native picker without selecting a document creates no check.
    with page.expect_file_chooser() as chooser:
        files.click()
    chooser.value.set_files([])
    page.get_by_role("button", name="Back", exact=True).click()
    expect(page.get_by_role("heading", name="Check document", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Return to document check", exact=True)).to_have_count(0)

    # The Seal PDF action must still open its actual stamping workflow.
    stamp.click()
    expect(page.get_by_role("heading", name="Seal PDF", exact=True)).to_be_visible()


def test_masthead_fits_with_large_text_on_a_narrow_phone(page):
    page.set_viewport_size({"width": 320, "height": 568})
    page.goto(BASE_URL)
    page.add_style_tag(content="html { font-size: 200%; }")
    expect(page.get_by_role("button", name="About QRed")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def test_desktop_groups_camera_and_file_with_seal_below(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto(BASE_URL)
    scan = page.get_by_role("button", name="Camera", exact=True)
    files = page.get_by_role("button", name="File", exact=True)
    stamp = page.get_by_role("button", name="Seal PDF")
    expect(scan).to_be_visible()
    expect(stamp).to_be_visible()
    scan_box = scan.bounding_box()
    stamp_box = stamp.bounding_box()
    assert scan_box is not None and stamp_box is not None
    file_box = files.bounding_box()
    assert abs(scan_box["y"] - file_box["y"]) < 3
    assert file_box["x"] > scan_box["x"]
    assert stamp_box["y"] > scan_box["y"] + scan_box["height"]
    expect(page.get_by_text("Use airplane mode for extra security", exact=True)).to_have_count(0)
    expect(page.locator('[data-qred-view="home"]').get_by_text("Files stay on this device.", exact=True)).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollHeight <= (window.visualViewport?.height ?? window.innerHeight)")

    links = page.get_by_role("navigation", name="Project information")
    for label, title in [("Privacy", "Privacy Policy"), ("Security", "Security & Architecture")]:
        with page.expect_popup() as popup:
            links.get_by_role("link", name=f"{label} (opens in a new tab)").click()
        expect(popup.value.get_by_role("heading", name=title, exact=True)).to_be_visible()
        popup.value.close()
    expect(links.get_by_role("link", name="Code on GitHub", exact=False)).to_have_attribute("href", "https://github.com/greyphilosophy/QRed")
    expect(links.get_by_role("link", name="Contact", exact=True)).to_have_attribute("href", "mailto:greyphilosophy%2BQRed@gmail.com")


def test_mobile_example_teaches_comparison_and_returns_to_the_real_tasks(page):
    page.add_init_script("Object.defineProperty(navigator, 'userAgentData', {value: {mobile: true}, configurable: true})")
    page.set_viewport_size({"width": 393, "height": 700})
    page.goto(BASE_URL)
    page.get_by_role("button", name="What if a date changes? Try an example", exact=True).click()
    heading = page.get_by_role("heading", name="Try an example", exact=True)
    expect(heading).to_be_focused()
    expect(page).to_have_title("QRed — Try an example")
    expect(page.get_by_role("heading", name="Meet a seal", exact=True)).to_be_visible()
    page.get_by_role("button", name="Compare a copy", exact=True).click()
    expect(page.get_by_role("heading", name="Compare the copy", exact=True)).to_be_visible()
    expect(page.get_by_text("Text matches the seal", exact=True)).to_be_visible()
    changed = page.get_by_role("button", name="Changed copy", exact=True)
    changed.click()
    expect(changed).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_text("Review the changed date", exact=True)).to_be_visible()
    close_up = page.get_by_role("img", name="Magnified photo difference", exact=True)
    expect(close_up).to_be_visible()
    close_up_box = close_up.bounding_box()
    assert close_up_box is not None and close_up_box["width"] > 150, close_up_box
    opener = page.get_by_role("button", name="Enlarge close-up", exact=True)
    previous_overflow = page.evaluate("document.body.style.overflow")
    opener.click()
    viewer = page.get_by_role("dialog", name="Enlarged close-up", exact=True)
    expect(viewer).to_be_visible()
    back_to_review = viewer.get_by_role("button", name="Back to review", exact=True).bounding_box()
    assert back_to_review is not None and back_to_review["height"] >= 44, back_to_review
    page.keyboard.press("Escape")
    expect(viewer).to_have_count(0)
    expect(opener).to_be_focused()
    assert page.evaluate("document.body.style.overflow") == previous_overflow
    decision = page.get_by_role("button", name="Difference found", exact=True)
    decision.click()
    expect(decision).to_have_attribute("aria-pressed", "true")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.get_by_role("button", name="Try your own document", exact=True).click()
    expect(page.get_by_role("heading", name="Try your own document", exact=True)).to_be_visible()
    page.get_by_role("button", name="Seal my PDF", exact=True).click()
    expect(page.get_by_role("heading", name="Seal PDF", exact=True)).to_be_focused()

    # Browser Back reopens a fresh example, without creating a real check.
    page.go_back()
    expect(page.get_by_role("heading", name="Meet a seal", exact=True)).to_be_visible()
    page.get_by_role("button", name="Compare a copy", exact=True).click()
    page.get_by_role("button", name="Try your own document", exact=True).click()
    page.get_by_role("button", name="Check my document", exact=True).click()
    expect(page.get_by_role("heading", name="Check document", exact=True)).to_be_focused()
    expect(page.get_by_role("button", name="Camera", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="File", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Return to document check", exact=True)).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollHeight <= (window.visualViewport?.height ?? window.innerHeight)")


def test_stamp_tool_asks_for_pdf_and_layout_before_signing_method(page):
    page.set_viewport_size({"width": 393, "height": 700})
    page.goto(BASE_URL)
    page.get_by_role("button", name="Seal PDF").click()

    pdf = page.get_by_role("button", name="Choose PDF", exact=True)
    layout = page.get_by_role("button", name="Change layout", exact=True)
    choices = page.locator(".sealing-method-grid button")
    expect(pdf).to_be_visible()
    expect(layout).to_be_visible()
    expect(page.locator(".seal-layout-summary strong")).to_have_text("Watermarks")
    expect(choices).to_have_count(5)
    expect(page.get_by_role("button", name="Sign with wallet", exact=True)).to_be_visible()
    for label in ("Sign in with Google", "Sign in with Microsoft", "Login with Amazon"):
        provider = page.get_by_role("button", name=label, exact=True)
        expect(provider.locator("svg")).to_have_count(1)
        expect(provider.locator("svg")).to_have_attribute("aria-hidden", "true")
    expect(page.get_by_role("button", name="Private key (offline)", exact=True)).to_be_visible()
    assert page.evaluate("""() => {
      const pdf = document.querySelector("#pdf-to-stamp");
      const layout = document.querySelector(".seal-layout-picker");
      const auth = document.querySelector(".sealing-method-grid button");
      return Boolean(pdf.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING) &&
             Boolean(layout.compareDocumentPosition(auth) & Node.DOCUMENT_POSITION_FOLLOWING);
    }""")
    assert all(button.get_attribute("aria-pressed") == "false" for button in choices.all())
    expect(page.get_by_label("Private Key", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Seal and save PDF")).to_have_count(0)

    choices.last.click()
    expect(page.get_by_label("Private Key", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Seal and save PDF")).to_be_visible()


def test_mobile_security_note_and_state_survive_about_and_browser_history(page):
    from pathlib import Path
    page.add_init_script("Object.defineProperty(navigator, 'userAgentData', {value: {mobile: true}, configurable: true})")
    page.set_viewport_size({"width": 393, "height": 700})
    page.goto(BASE_URL)
    expect(page.get_by_text("Use airplane mode for extra security", exact=True)).to_be_visible()
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    file_path = Path(__file__).parent / "fixtures" / "live-qa-invoice.pdf"
    page.get_by_label("Open PDF", exact=True).set_input_files(str(file_path))
    choose_layout(page, "seal-sheets")
    page.get_by_role("button", name="About QRed", exact=True).click()
    expect(page.get_by_role("heading", name="What is QRed?", exact=True)).to_be_visible()
    invitation = page.get_by_role("region", name="For issuing authorities")
    expect(invitation).to_be_visible()
    expect(invitation).to_contain_text("barcode specification, field definitions and a sample document with a test barcode")
    expect(invitation).to_contain_text("fictional data only")
    expect(invitation).to_contain_text("Never send real records or private keys")
    # The current document and its filename must stay out of the email link.
    expect(invitation.get_by_role("link", name="Email us")).to_have_attribute(
        "href", "mailto:greyphilosophy%2BQRed@gmail.com")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.get_by_role("button", name="Back", exact=True).click()
    expect(page.locator(".seal-file-name")).to_have_text("live-qa-invoice.pdf")
    expect(page.locator(".seal-layout-summary strong")).to_have_text("Separate seal pages")
    page.go_back()
    expect(page.get_by_role("heading", name="Check document", exact=True)).to_be_visible()
    page.go_forward()
    expect(page.locator(".seal-file-name")).to_have_text("live-qa-invoice.pdf")
    expect(page.locator(".seal-layout-summary strong")).to_have_text("Separate seal pages")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")


@pytest.mark.parametrize("width,height", [(320, 568), (393, 700)])
def test_mobile_sealing_progress_remains_visible_until_download(page, tmp_path, width, height):
    """Observe actual painted progress while the real watermark sealer runs."""
    reduced_motion = width == 320
    page.emulate_media(reduced_motion="reduce" if reduced_motion else "no-preference")
    page.add_init_script("Object.defineProperty(navigator, 'userAgentData', {value: {mobile: true}, configurable: true})")
    page.set_viewport_size({"width": width, "height": height})
    page.goto(BASE_URL)
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_label("Open PDF", exact=True).set_input_files(
        str(Path(__file__).parent / "fixtures" / "live-qa-invoice.pdf"))
    page.get_by_role("button", name="Generate key pair", exact=True).click()
    expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")

    # The action is well below the viewport on a phone. Observe animation
    # frames, without scrolling to the progress panel from the test or
    # replacing any PDF/OCR/signing/placement work with a stub.
    page.evaluate("""() => {
      window.__sealProgressFrames = [];
      let scheduled = false;
      const observeFrame = () => {
        scheduled = false;
        const status = document.querySelector('[role="status"][aria-label="PDF sealing progress"]');
        const panel = status?.closest('.seal-progress-panel');
        if (!panel) return;
        const box = panel.getBoundingClientRect();
        const viewport = window.visualViewport;
        const progress = panel.querySelector('progress');
        const spinner = getComputedStyle(panel.querySelector('h3'), '::before');
        const clear = document.querySelector('.qred-seal-session-actions button');
        const record = {
          text: status.textContent,
          top: box.top, bottom: box.bottom, left: box.left, right: box.right,
          viewportTop: viewport?.offsetTop ?? 0,
          viewportBottom: (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight),
          viewportWidth: viewport?.width ?? innerWidth,
          indeterminate: Boolean(progress && !progress.hasAttribute('value')),
          compact: progress?.getBoundingClientRect().width <= 1 && parseFloat(spinner.width) > 0,
          spinning: spinner.animationName !== 'none' && spinner.animationIterationCount === 'infinite',
          clearDisabled: clear?.disabled === true,
          noOverflow: document.documentElement.scrollWidth <= innerWidth,
        };
        const previous = window.__sealProgressFrames.at(-1);
        if (!previous || previous.text !== record.text || previous.top !== record.top) {
          window.__sealProgressFrames.push(record);
        }
      };
      window.__sealProgressObserver = new MutationObserver(() => {
        if (!scheduled) {
          scheduled = true;
          requestAnimationFrame(observeFrame);
        }
      });
      window.__sealProgressObserver.observe(document.querySelector('.pdf-seal-form'), {
        subtree: true, childList: true, characterData: true, attributes: true,
      });
    }""")
    with page.expect_download(timeout=90000) as downloaded:
        page.get_by_role("button", name="Seal and save PDF", exact=True).click()
    saved = tmp_path / downloaded.value.suggested_filename
    downloaded.value.save_as(saved)
    assert saved.read_bytes().startswith(b"%PDF-"), "The real sealer did not save a PDF"
    expect(page.locator("#stamp-result")).to_contain_text("Download started:")
    expect(page.get_by_role("status", name="PDF sealing progress", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Finish & clear", exact=True)).to_be_enabled()

    frames = page.evaluate("""() => {
      window.__sealProgressObserver.disconnect();
      return window.__sealProgressFrames;
    }""")
    assert frames, "No sealing progress reached an animation frame before download"
    for expected in ("Reading page 1 of 1", "Recognizing text on page 1 of 1",
                     "Rechecking text on page 1 of 1", "Checking seals on page 1 of 1"):
        matching = [frame for frame in frames if expected in frame["text"]]
        assert matching, (expected, frames)
        assert any(frame["top"] >= frame["viewportTop"] and
                   frame["bottom"] <= frame["viewportBottom"] and
                   frame["left"] >= 0 and frame["right"] <= frame["viewportWidth"]
                   for frame in matching), (width, height, expected, matching)
    for frame in frames:
        assert frame["indeterminate"], ("Progress must be indeterminate", frame)
        # A full-width native bar can look finished during the last page's OCR.
        assert frame["compact"] and frame["spinning"] != reduced_motion, frame
        assert frame["clearDisabled"], ("Finish & clear was enabled during sealing", frame)
        assert frame["noOverflow"], ("The sealing view overflowed horizontally", frame)


@pytest.mark.parametrize("path", ["/", "/app/"])
def test_installed_app_leaves_provider_callbacks_in_browser(page, path):
    # Android can open in-scope links in the installed app during a browser sign-in.
    # Check Chromium's effective scope, including its fallback for an invalid scope.
    session = page.context.new_cdp_session(page)
    page.goto(BASE_URL + path, wait_until="networkidle")
    assert page.url == BASE_URL + path
    result = session.send("Page.getAppManifest")
    assert not result["errors"]
    manifest = result["manifest"]
    assert manifest["id"] == BASE_URL + "/"
    for provider in ("google", "microsoft", "amazon"):
        callback = f"{BASE_URL}/api/auth/{provider}/callback"
        assert not callback.startswith(manifest["scope"])
    assert manifest["startUrl"] == manifest["scope"] == BASE_URL + "/app/"


@pytest.mark.parametrize("path", ["/", "/app/"])
@pytest.mark.parametrize("provider,provider_url", [
    ("Google", "https://accounts.google.com/o/oauth2/v2/auth"),
    ("Microsoft", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"),
    ("Amazon", "https://www.amazon.com/ap/oa"),
])
def test_prepared_provider_link_opens_direct_popup_without_losing_pdf(page, path, provider, provider_url):
    """Provider opens in a real isolated browser context, without a QRed waiting tab."""
    import json
    from pathlib import Path

    page.add_init_script("Object.defineProperty(navigator, 'userAgentData', {value: {mobile: true}, configurable: true})")
    page.set_viewport_size({"width": 393, "height": 700})
    file_path = Path(__file__).parent / "fixtures" / "live-qa-invoice.pdf"
    calls = []

    def auth_api(route):
        url = route.request.url
        calls.append({"url": url, "body": route.request.post_data or ""})
        if url.endswith("/api/auth/config"):
            route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "google": True, "microsoft": True, "amazon": True,
            }))
            return
        for name, address in [
            ("google", "https://accounts.google.com/o/oauth2/v2/auth"),
            ("microsoft", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"),
            ("amazon", "https://www.amazon.com/ap/oa"),
        ]:
            if url.endswith("/api/auth/" + name + "/start"):
                route.fulfill(status=200, content_type="application/json",
                              body=json.dumps({
                                  "id": ("session" + name).ljust(43, "a"),
                                  "secret": ("secret" + name).ljust(43, "b"),
                                  "authorize_url": address + "?state=" + name,
                              }))
                return
        if url.endswith("/status"):
            route.fulfill(status=200, content_type="application/json",
                          body='{"status":"pending"}')
            return
        if url.endswith("/finish"):
            route.fulfill(status=200, content_type="application/json",
                          body='{"finished":true}')
            return
        route.abort()

    page.route("**/api/auth/**", auth_api)
    page.context.route(provider_url + "**",
                       lambda route: route.fulfill(status=200, content_type="text/html",
                                                   body="<h1>Provider login page</h1>"))
    page.goto(BASE_URL + path)
    page.get_by_role("button", name="Seal PDF").click()
    page.get_by_label("Open PDF", exact=True).set_input_files(str(file_path))
    link = page.get_by_role("link", name={"Google": "Sign in with Google", "Microsoft": "Sign in with Microsoft", "Amazon": "Login with Amazon"}[provider])
    expect(link).to_be_visible(timeout=30000)
    assert link.get_attribute("href").startswith(provider_url)
    assert "noopener" in link.get_attribute("rel")

    with page.context.expect_page() as popup_event:
        link.click()
    popup = popup_event.value
    expect(popup.get_by_role("heading", name="Provider login page")).to_be_visible()
    assert popup.url.startswith(provider_url)
    assert "auth-pending" not in popup.url
    assert page.evaluate("""() => ({
      count: document.querySelector("#pdf-to-stamp").files.length,
      filename: document.querySelector("#pdf-to-stamp").files[0].name
    })""") == {"count": 1, "filename": "live-qa-invoice.pdf"}

    check_status = page.get_by_role("button", name="Check sign-in status", exact=True)
    cancel = page.get_by_role("button", name="Cancel sealing", exact=True)
    progress = page.get_by_role("status", name="PDF sealing progress", exact=True)
    expect(progress).to_contain_text("Waiting for " + provider + " sign-in")
    expect(check_status).to_be_visible(timeout=30000)
    expect(cancel).to_be_visible()
    status_box, cancel_box = check_status.bounding_box(), cancel.bounding_box()
    viewport_height = page.evaluate("window.visualViewport?.height ?? window.innerHeight")
    for button_box in (progress.bounding_box(), status_box, cancel_box):
        assert button_box is not None
        assert button_box["y"] >= 0 and button_box["y"] + button_box["height"] <= viewport_height, button_box
    for button_box in (status_box, cancel_box):
        assert button_box["width"] >= 44 and button_box["height"] >= 44, button_box
    horizontal_gap = max(cancel_box["x"] - status_box["x"] - status_box["width"],
                         status_box["x"] - cancel_box["x"] - cancel_box["width"])
    vertical_gap = max(cancel_box["y"] - status_box["y"] - status_box["height"],
                       status_box["y"] - cancel_box["y"] - cancel_box["height"])
    assert max(horizontal_gap, vertical_gap) >= 8, (status_box, cancel_box, horizontal_gap, vertical_gap)

    # Dismissing a picker before its callback must leave the original tab waiting.
    popup.close()
    check_status.click()
    expect(progress).to_contain_text("Sign-in is not complete yet")
    expect(page.locator("#stamp-result")).to_have_count(0)
    cancel.click()
    expect(page.locator("#stamp-result")).to_have_text("Sealing cancelled.")

    # The only network requests bearing a document commitment go to QRed,
    # never to the third-party provider. No PDF bytes are in any auth body.
    for call in calls:
        assert "%PDF" not in call["body"]
        assert "Invoice" not in call["body"]


@pytest.mark.parametrize("already_read", [True, False], ids=["after-pdf-check", "before-first-pdf"])
def test_sealing_across_a_deployment(browser, already_read):
    """An update retires the open tab's remaining hashed application scripts."""
    source = Path(__file__).parent / "fixtures" / "live-qa-invoice.pdf"
    with browser.new_context(service_workers="block", viewport={"width": 360, "height": 740}) as context:
        page = context.new_page()
        starts, missing = [], []

        def start(route):
            starts.append(route.request.url)
            route.fulfill(json={"authorize_url": "https://accounts.google.com/o/oauth2/v2/auth?state=test"})

        def retired(route):
            missing.append(route.request.url)
            route.fulfill(status=404, body="Retired asset")

        context.route("**/api/auth/config", lambda route: route.fulfill(json={"google": True}))
        context.route("**/api/auth/google/start", start)
        page.goto(BASE_URL, wait_until="networkidle")
        if already_read:
            with page.expect_file_chooser() as chooser:
                page.get_by_role("button", name="File", exact=True).click()
            with page.expect_response("**/assets/pdf.worker*.mjs") as worker:
                chooser.value.set_files(source)
            assert worker.value.ok
            page.get_by_role("button", name="Finish & clear", exact=True).click()

        # Retire application chunks only. PDF.js and the OCR model still run
        # normally. A second lazy import for source OCR used to strand this tab.
        page.route("**/assets/*.js", retired)
        page.get_by_role("button", name="Seal PDF", exact=True).click()
        page.get_by_label("Open PDF", exact=True).set_input_files(source)
        if not already_read:
            recover = page.get_by_role("link", name="Open QRed in a new tab")
            expect(recover).to_be_visible(timeout=15000)
            assert missing and not starts
            expect(page.get_by_role("button", name="Retry preparation")).to_have_count(0)
            expect(page.locator(".sealing-methods")).not_to_contain_text("/assets/")
            with context.expect_page() as opened:
                recover.click()
            expect(page.locator(".seal-file-name")).to_have_text(source.name)
            page = opened.value
            page.get_by_label("Open PDF", exact=True).set_input_files(source)

        expect(page.get_by_role("link", name="Sign in with Google")).to_be_visible(timeout=30000)
        assert len(starts) == 1
        if already_read:
            page.get_by_role("button", name="Private key (offline)", exact=True).click()
            page.get_by_role("button", name="Generate key pair", exact=True).click()
            expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")
            with page.expect_download(timeout=90000):
                page.get_by_role("button", name="Seal and save PDF", exact=True).click()
            expect(page.locator("#stamp-result")).to_contain_text("Download started:")
            expect(page.locator("#stamp-result")).not_to_contain_text("OCR was unavailable")
            assert not missing

"""Real SMART Health Card pixels and imports with guarded browser networking."""
import json
import subprocess
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest
from playwright.sync_api import expect
from reportlab.pdfgen.canvas import Canvas

from browser_helpers import BASE_URL, OfflineNetworkGuard, browse_files, prepare_text_for_offline, wait_for_offline_resources
from fixture_support import ROOT
from signing_key_support import check_requests, record_lookups


@pytest.fixture(scope="module")
def cards(tmp_path_factory):
    directory = tmp_path_factory.mktemp("smart-health")
    subprocess.run(["node", "tests/smart_health_fixture.mjs", str(directory)], cwd=ROOT, check=True)
    pdf = Canvas(str(directory / "page.pdf"), pagesize=(612, 792), invariant=True)
    pdf.drawImage(str(directory / "valid.png"), 126, 216, 360, 360)
    pdf.save()
    return directory


@contextmanager
def _offline(browser, origin=BASE_URL, site=None):
    context = browser.new_context(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
    try:
        guard = OfflineNetworkGuard(context, origin, build=site)
        page = context.new_page()
        page.goto(origin, wait_until="networkidle")
        if site is not None:
            prepare_text_for_offline(page)
            page.get_by_role("button", name="QRed home").click()
        wait_for_offline_resources(page, photo=True, pdf=site is not None)
        guard.block()
        yield page
        page.wait_for_load_state("networkidle")
        guard.assert_quiet()
    finally:
        context.close()


def _open(page, file, *, continuation=False):
    result = page.get_by_role("region", name="SMART Health Card")
    with page.expect_file_chooser() as picker:
        if continuation:
            result.get_by_role("button", name="Choose next file").click()
        else:
            browse_files(page)
    picker.value.set_files(file)
    return result


def _clear(page):
    page.get_by_role("button", name="Finish & clear", exact=True).click()
    expect(page.get_by_role("region", name="SMART Health Card")).to_have_count(0)
    expect(page.locator("body")).not_to_contain_text("Fictionalpatient")
    assert page.evaluate(r"""() => !/Fictionalpatient|shc:\//.test(
        JSON.stringify([localStorage, sessionStorage, history.state]))""")


def _check_withheld(result):
    body = result.page.locator("body")
    for hidden in ["Fictionalpatient", "1991-03-04", "1992-03-04", "shc:/", "Signed fields",
                   "SMART Health Card signature verified"]:
        expect(body).not_to_contain_text(hidden)


def _check_failure(result, message):
    expect(result.get_by_role("alert")).to_contain_text(message, timeout=15000)
    expect(result.get_by_role("button", name="Look up key")).to_have_count(0)
    _check_withheld(result)
    _clear(result.page)


def test_shipped_directory_withholds_unknown_patient_data(browser, cards):
    # The production bundle must never trust our temporary issuer. The raw QR
    # itself contains the patient's information and must stay out of notices.
    with _offline(browser) as page:
        result = _open(page, cards / "valid.png")
        _check_failure(result, "Issuer or signing key unavailable")


@pytest.fixture
def issuer_page(browser, cards):
    site = cards / "site"
    handler = partial(SimpleHTTPRequestHandler, directory=str(site))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with _offline(browser, f"http://127.0.0.1:{server.server_port}", site) as page:
                yield page
        finally:
            server.shutdown()
            thread.join()


def test_scanned_smart_health_card_checks_signed_fields_offline(issuer_page, cards):
    page = issuer_page
    for name in ("valid.png", "second.png", "example.smart-health-card", "page.pdf"):
        result = _open(page, cards / name)
        if name == "second.png":
            expect(result).to_contain_text("1 of 2 QR codes collected", timeout=15000)
            expect(page.locator("body")).not_to_contain_text("Fictionalpatient")
            result = _open(page, cards / "first.png", continuation=True)
        expect(result.get_by_role("heading", name="SMART Health Card signature verified")).to_be_visible(timeout=30000)
        expect(result).to_contain_text("VCI Directory")
        expect(result).to_contain_text("Fictional Clinic")
        expect(result).to_contain_text("Current revocation status and holder identity were not checked.")
        expect(result).to_contain_text("https://issuer.example/clinic")
        expect(result.get_by_text("Fictionalpatient")).to_be_hidden()
        result.locator("summary").filter(has_text="Signed fields").click()
        expect(result.get_by_text("Fictionalpatient")).to_be_visible()
        expect(result).to_contain_text("1991-03-04")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        _clear(page)
    # Only the signed date changed. A known issuer alone cannot release these fields.
    _check_failure(_open(page, cards / "changed.png"), "signature did not verify")


def test_issuer_key_lookup_requires_consent_and_rechecks_signature(issuer_page, cards):
    page = issuer_page
    url = "https://issuer.example/clinic/.well-known/jwks.json"
    jwks = json.loads((cards / "jwks.json").read_text())
    requests = record_lookups(page, url, jwks)
    page.context.set_offline(False)  # The guard still blocks all traffic except the exact test URL.

    def prompt_for(name, expected_requests):
        result = _open(page, cards / name)
        prompt = result.get_by_role("region", name="Online key lookup")
        expect(prompt).to_contain_text(url, timeout=15000)
        expect(prompt).to_contain_text("IP address")
        _check_withheld(result)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert len(requests) == expected_requests
        return result, prompt

    result, prompt = prompt_for("rotated.png", 0)
    prompt.get_by_role("button", name="Continue offline").click()
    _check_failure(result, "Issuer or signing key unavailable")

    result, prompt = prompt_for("rotated.png", 0)
    prompt.get_by_role("button", name="Look up key").click()
    expect(result.get_by_role("heading", name="SMART Health Card signature verified")).to_be_visible()
    expect(result).to_contain_text("Key retrieved from the issuer’s website")
    expect(result).to_contain_text(url)
    expect(result).to_contain_text("The VCI Directory lists this issuer")
    expect(result).to_contain_text("entry did not include this key")
    expect(result.get_by_text("Fictionalpatient")).to_be_hidden()
    result.locator("summary").filter(has_text="Signed fields").click()
    expect(result.get_by_text("Fictionalpatient")).to_be_visible()
    expect(result).to_contain_text("1991-03-04")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    _clear(page)
    assert page.evaluate("async url => !(await caches.match(url))", url)

    # The altered card needs fresh consent and must fail with the very same issuer key.
    result, prompt = prompt_for("rotated-changed.smart-health-card", 1)
    prompt.get_by_role("button", name="Look up key").click()
    _check_failure(result, "signature did not verify")
    assert len(requests) == 2
    check_requests(requests, url, jwks["keys"][0]["kid"])


@pytest.mark.parametrize("name", ["example.smart-health-card", "page.pdf"])
def test_standalone_directs_card_files_to_main_app_without_showing_payload(page, cards, name):
    page.goto(BASE_URL + "/verify.htm", wait_until="networkidle")
    _open(page, cards / name)
    notice = page.locator("#credentialNotice")
    expect(notice).to_be_visible(timeout=45000)
    expect(notice.get_by_role("link", name="main QRed app")).to_have_attribute("href", "/")
    expect(page.locator("#resultContent")).to_contain_text("main QRed app to check this SMART Health Card", timeout=45000)
    expect(page.locator("body")).not_to_contain_text("shc:/")
    expect(page.locator("body")).not_to_contain_text("Fictionalpatient")

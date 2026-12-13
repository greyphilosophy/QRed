"""Production PDF issuance and request assertions shared by the key verification browser tests."""
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect

from browser_helpers import BASE_URL, browse_files, choose_layout, stamp_and_save
from fixture_support import fixture_path


def issue_pdf(page, tmp_path, identifier, *, ssh=False):
    page.goto(BASE_URL, wait_until="networkidle")
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_role("button", name="Generate key pair", exact=True).click()
    expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")
    action = "Save SSH public key" if ssh else "Save public key"
    expect(page.get_by_role("button", name=action, exact=True)).to_be_enabled()
    with page.expect_download() as download:
        page.get_by_role("button", name=action, exact=True).click()
    public = download.value.path().read_text().strip()
    if ssh:
        assert download.value.suggested_filename.endswith(".pub")
        assert public.startswith("ssh-ed25519 ")
    if identifier:
        page.get_by_label("Public key identifier (optional)", exact=True).fill(identifier)
    choose_layout(page, "seal-sheets")
    source = fixture_path("sealing-ocr", "QRed_Clear_Control.pdf")
    sealed, result = stamp_and_save(page, source, tmp_path / "sealed.pdf")
    assert b"%QRED-FINAL-PDF-1 " in sealed.read_bytes()
    return public, sealed, result["key_id"]


def record_lookups(page, url, body):
    requests = []

    def resolve(route):
        request = route.request
        requests.append((request.method, request.url, request.post_data_buffer, request.all_headers()))
        route.fulfill(json=body, headers={"Access-Control-Allow-Origin": "*"})

    page.context.route(url, resolve)
    return requests


def check_requests(requests, url, key_id):
    for verb, target, body, headers in requests:
        assert (verb, target, body) == ("GET", url, None)
        assert not {"referer", "cookie", "authorization"}.intersection(headers)
        assert all(key_id not in header for header in headers.values())


def open_file(page, source):
    # The service worker can finish network activity before the cached app renders the picker.
    page.wait_for_load_state("load")
    expect(page.get_by_role("button", name=re.compile(r"^(File|Browse files)$")).first).to_be_visible(timeout=15000)
    with page.expect_file_chooser() as chosen:
        browse_files(page)
    chosen.value.set_files(source)


def check_prompt(prompt, provider, url, identifier, *, manual=None):
    if manual:
        field = prompt.get_by_label("Issuer DID or account", exact=True)
        expect(field).to_have_value("")
        expect(prompt.get_by_role("button", name="Look up key", exact=True)).to_be_disabled()
        field.fill(manual)
    expect(prompt).to_contain_text("Key source · " + provider)
    expect(prompt).to_contain_text(urlsplit(url).hostname)
    expect(prompt).to_contain_text(identifier)
    expect(prompt).to_contain_text("IP address")
    expect(prompt.get_by_role("button", name="Look up key", exact=True)).to_be_enabled()

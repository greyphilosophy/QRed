"""Real sealed PDFs, optical recovery and a consent-gated external DID response."""
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from browser_helpers import BASE_URL, OfflineNetworkGuard, browse_files, choose_layout, stamp_and_save
from fixture_support import DEMO_PUBLIC_KEY, fixture_path


def _issue(page, tmp_path, identifier):
    page.goto(BASE_URL, wait_until="networkidle")
    page.get_by_role("button", name="Seal PDF", exact=True).click()
    page.get_by_role("button", name="Private key (offline)", exact=True).click()
    page.get_by_role("button", name="Generate key pair", exact=True).click()
    expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")
    with page.expect_download() as download:
        page.get_by_role("button", name="Save public key", exact=True).click()
    public = download.value.path().read_text().strip()
    if identifier:
        page.get_by_label("Public key identifier (optional)", exact=True).fill(identifier)
    choose_layout(page, "seal-sheets")
    source = fixture_path("sealing-ocr", "QRed_Clear_Control.pdf")
    sealed, result = stamp_and_save(page, source, tmp_path / "sealed.pdf")
    assert b"%QRED-FINAL-PDF-1 " in sealed.read_bytes()
    return public, sealed, result["key_id"]


@pytest.mark.parametrize("embedded", [True, False], ids=["signed-web-did", "manual-cheqd-did"])
def test_native_pdf_lookup_uses_only_the_disclosed_did(page, tmp_path, embedded):
    did = "did:web:records.example" if embedded else "did:cheqd:mainnet:55dbc8bf-fba3-4117-855c-1e0dc1d3bb47"
    provider = "did:web" if embedded else "cheqd"
    method = did + "#one"
    url = ("https://records.example/.well-known/did.json" if embedded
           else "https://resolver.cheqd.net/1.0/identifiers/" + did)
    host = urlsplit(url).hostname
    page.set_viewport_size({"width": 390, "height": 844})
    guard = OfflineNetworkGuard(page.context)
    public, sealed, key_id = _issue(page, tmp_path, method if embedded else None)
    guard.assert_quiet()

    document = {
        "id": did, "assertionMethod": [method],
        "verificationMethod": [{
            "id": method, "controller": did, "type": "JsonWebKey2020",
            "publicKeyJwk": {"kty": "OKP", "crv": "Ed25519", "x": public},
        }],
    }
    requests = []

    def resolve(route):
        request = route.request
        requests.append((request.method, request.url, request.post_data_buffer, request.all_headers()))
        route.fulfill(json=document if embedded else {"didDocument": document},
                      headers={"Access-Control-Allow-Origin": "*"})

    page.context.route(url, resolve)
    # Start with no sealer memory. The downloaded PDF is the verifier's only document input.
    page.goto("about:blank")
    page.goto(BASE_URL + ("/" if embedded else "/verify.htm"), wait_until="networkidle")
    prompt = page.locator(".external-lookup")
    exact = page.get_by_role("region", name="PDF file verification", exact=True)
    finish = page.get_by_role("button", name="Finish & clear", exact=True)

    def open_pdf():
        with page.expect_file_chooser() as chosen:
            browse_files(page)
        chosen.value.set_files(sealed)
        expect(exact).to_have_attribute("data-status", "untrusted", timeout=60000)
        if not embedded:
            field = prompt.get_by_label("Issuer DID", exact=True)
            expect(field).to_have_value("")
            expect(prompt.get_by_role("button", name="Look up key", exact=True)).to_be_disabled()
            field.fill(method)
        expect(prompt).to_contain_text("Key source · " + provider)
        expect(prompt).to_contain_text(host)
        expect(prompt).to_contain_text(did)
        expect(prompt).to_contain_text("IP address")
        expect(prompt.get_by_role("button", name="Look up key", exact=True)).to_be_enabled()
        guard.assert_quiet()

    open_pdf()
    prompt.get_by_role("button", name="Continue offline", exact=True).click()
    expect(exact).to_have_attribute("data-status", "untrusted")
    prompt.get_by_role("button", name="Show online lookup", exact=True).click()
    assert requests == []

    prompt.get_by_role("button", name="Look up key", exact=True).click()
    expect(exact).to_have_attribute("data-status", "matched", timeout=30000)
    signer = exact.get_by_role("region", name="Signer information", exact=True)
    expect(signer).to_contain_text(key_id)
    expect(signer).to_contain_text("Signature matches a key from " + provider)
    expect(signer).to_contain_text(host)
    expect(signer).to_contain_text(method)
    expect(signer).to_contain_text("Signer identity unconfirmed.")
    finish.click()

    # Finish clears the downloaded key and any consent to fetch it.
    open_pdf()
    assert len(requests) == 1

    # Same DID and method, different valid public key. The PDF must stay unverified.
    document["verificationMethod"][0]["publicKeyJwk"]["x"] = DEMO_PUBLIC_KEY.rstrip("=")
    prompt.get_by_role("button", name="Look up key", exact=True).click()
    expect(prompt.get_by_role("alert")).to_contain_text("No matching document signing key")
    expect(exact).to_have_attribute("data-status", "untrusted")
    expect(signer).to_have_count(0)
    guard.assert_quiet()
    assert len(requests) == 2
    for verb, target, body, headers in requests:
        assert (verb, target, body) == ("GET", url, None)
        assert not {"referer", "cookie", "authorization"}.intersection(headers)
        assert all(key_id not in header for header in headers.values())

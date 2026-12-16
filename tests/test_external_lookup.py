"""Real sealed PDFs, optical recovery and consent-gated public key lookups."""
import base64
import hashlib
import json
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from browser_helpers import BASE_URL, OfflineNetworkGuard, show_seal_details
from fixture_support import DEMO_PUBLIC_KEY, fixture_path
from signing_key_support import check_prompt, check_requests, issue_pdf, open_file, record_lookups


@pytest.mark.parametrize("scenario", ["signed-web-did", "manual-cheqd-did", "bank-web-did"])
def test_native_pdf_lookup_uses_only_the_disclosed_did(page, tmp_path, scenario):
    embedded = scenario != "manual-cheqd-did"
    bank = scenario == "bank-web-did"
    website = "dshs.wa.gov"
    if bank:
        # The real release directory is local. The DID response and signing key are fictional.
        directory = Path(__file__).resolve().parents[1] / "frontend/build/registry/fdic/domains.json"
        website, (institution, number) = next(iter(json.loads(directory.read_bytes()).items()))
    did = "did:web:" + website if embedded else "did:cheqd:mainnet:55dbc8bf-fba3-4117-855c-1e0dc1d3bb47"
    provider = "did:web" if embedded else "cheqd"
    method = did + "#one"
    url = (f"https://{website}/.well-known/did.json" if embedded
           else "https://resolver.cheqd.net/1.0/identifiers/" + did)
    host = urlsplit(url).hostname
    page.set_viewport_size({"width": 390, "height": 844})
    guard = OfflineNetworkGuard(page.context)
    public, sealed, key_id = issue_pdf(page, tmp_path, method if embedded else None)
    guard.assert_quiet()

    document = {
        "id": did, "assertionMethod": [method],
        "verificationMethod": [{
            "id": method, "controller": did, "type": "JsonWebKey2020",
            "publicKeyJwk": {"kty": "OKP", "crv": "Ed25519", "x": public},
        }],
    }
    requests = record_lookups(page, url, document if embedded else {"didDocument": document})
    # Start with no sealer memory. The downloaded PDF is the verifier's only document input.
    page.goto("about:blank")
    page.goto(BASE_URL + ("/" if embedded else "/verify.htm"), wait_until="networkidle")
    prompt = page.locator(".external-lookup")
    exact = page.get_by_role("region", name="PDF file verification", exact=True)
    finish = page.get_by_role("button", name="Finish & clear", exact=True)

    def open_pdf():
        open_file(page, sealed)
        expect(exact).to_have_attribute("data-status", "untrusted", timeout=60000)
        check_prompt(prompt, provider, url, did, manual=None if embedded else method)
        expect(page.get_by_text("FDIC BankFind ·")).to_have_count(0)
        expect(page.get_by_text("CISA .gov directory")).to_have_count(0)
        expect(page.get_by_text("Research Organization Registry ·")).to_have_count(0)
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
    if bank:
        expect(signer).to_contain_text(f"{institution} reported {website} as its website")
        expect(signer).to_contain_text("FDIC BankFind · FDIC certificate number " + number)
        expect(signer).to_contain_text("does not verify a bank account")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    elif embedded:
        expect(signer).to_contain_text("Organization for dshs.wa.gov")
        expect(signer).to_contain_text("Washington Department of Social and Health Services")
        expect(signer).to_contain_text("Research Organization Registry · 01g7ypx22")
        expect(signer).to_contain_text("Parent domain wa.gov")
        expect(signer).to_contain_text("CISA .gov directory")
        expect(signer).to_contain_text("does not verify the signer or their authority")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    else:
        expect(signer).not_to_contain_text("CISA .gov directory")
        expect(signer).not_to_contain_text("Research Organization Registry")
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
    check_requests(requests, url, key_id)


def _demo_ssh_key():
    wire = b"\0\0\0\x0bssh-ed25519\0\0\0\x20" + base64.urlsafe_b64decode(DEMO_PUBLIC_KEY)
    return "ssh-ed25519 " + base64.b64encode(wire).decode("ascii")


def _check_account(page, guard, provider, url, source, key_id, rejected, allowed, *, manual=False):
    response = [rejected]
    requests = record_lookups(page, url, response)
    open_file(page, source)
    prompt = page.locator(".external-lookup")
    expect(prompt).to_be_visible(timeout=60000)
    account = provider.lower() + ":ExampleSigner"
    check_prompt(prompt, provider, url, account, manual=account if manual else None)
    prompt.get_by_role("button", name="Continue offline", exact=True).click()
    prompt.get_by_role("button", name="Show online lookup", exact=True).click()
    assert requests == []
    guard.assert_quiet()

    signer = page.get_by_role("region", name="Signer information", exact=True)
    lookup = prompt.get_by_role("button", name="Look up key", exact=True)
    lookup.click()
    expect(prompt.get_by_role("alert")).to_contain_text("No matching document signing key")
    expect(signer).to_have_count(0)
    assert len(requests) == 1

    response[0] = allowed
    lookup.click()
    expect(signer).to_contain_text(key_id, timeout=30000)
    for text in [provider, "@ExampleSigner", urlsplit(url).hostname, "Signer identity unconfirmed."]:
        expect(signer).to_contain_text(text)
    expect(prompt).to_have_count(0)
    guard.assert_quiet()
    assert len(requests) == 2
    check_requests(requests, url, key_id)


def test_github_account_signed_into_pdf_matches_exported_ssh_key(page, tmp_path):
    page.set_viewport_size({"width": 390, "height": 844})
    guard = OfflineNetworkGuard(page.context)
    public, sealed, key_id = issue_pdf(page, tmp_path, "github:ExampleSigner", ssh=True)
    guard.assert_quiet()
    page.goto("about:blank")
    page.goto(BASE_URL, wait_until="networkidle")
    url = "https://api.github.com/users/ExampleSigner/ssh_signing_keys?per_page=100"
    # A different valid signing key on the expected account cannot authenticate this PDF.
    _check_account(page, guard, "GitHub", url, sealed, key_id,
                   {"id": 42, "key": _demo_ssh_key()}, {"id": 43, "key": public})
    exact = page.get_by_role("region", name="PDF file verification", exact=True)
    expect(exact).to_have_attribute("data-status", "matched")


def test_gitlab_account_supplied_after_scan_requires_signing_permission(page):
    page.set_viewport_size({"width": 390, "height": 844})
    guard = OfflineNetworkGuard(page.context)
    page.context.route("**/api/keys/default", lambda route: route.fulfill(status=503, json={}))
    page.goto(BASE_URL + "/verify.htm", wait_until="networkidle")
    source = fixture_path("compact-qr", "invoice-full-300dpi.png")
    key_id = hashlib.sha256(base64.urlsafe_b64decode(DEMO_PUBLIC_KEY)).hexdigest()[:16]
    url = "https://gitlab.com/api/v4/users/ExampleSigner/keys?per_page=100"
    entry = {"id": 42, "key": _demo_ssh_key(), "usage_type": "signing", "expires_at": None}
    # Even an exact key match is insufficient when GitLab only permits authentication.
    _check_account(page, guard, "GitLab", url, source, key_id, {**entry, "usage_type": "auth"}, entry, manual=True)
    show_seal_details(page)
    expect(page.locator("#resultStatus")).to_have_text("Seal authenticated")
    expect(page.locator("#resultContent")).to_contain_text("Approved total: $123.45")


def test_independent_cheqd_accreditation_and_saved_key_offline(page, tmp_path):
    base = "https://resolver.cheqd.net/1.0/identifiers/"
    did = "did:cheqd:mainnet:55dbc8bf-fba3-4117-855c-1e0dc1d3bb47"
    authority = "did:cheqd:mainnet:e1fe20a2-2cb2-421e-a700-9f1a78bf00f2"
    address = authority + "/resources/71cc8d61-d769-44ca-a492-4128648b5058"
    guard = OfflineNetworkGuard(page.context)
    page.set_viewport_size({"width": 390, "height": 844})
    public, sealed, key_id = issue_pdf(page, tmp_path, did + "#one")
    signature = subprocess.run(["node", "--input-type=module", "-e", """
        import {generateKeyPairSync, sign} from "node:crypto";
        const [iss, sub] = process.argv.slice(1);
        const { publicKey, privateKey } = generateKeyPairSync("ed25519");
        const encode = v => Buffer.from(JSON.stringify(v)).toString("base64url");
        const vc = { type: ["VerifiableCredential", "VerifiableAccreditationToAttest"],
          credentialSubject: { name: "Example Town Clerk", accreditedFor: [
            {schemaId: "https://example.org/birth", types: ["BirthCertificate"]}] } };
        const input = encode({alg: "EdDSA", kid: iss + "#key"}) + "." + encode({iss, sub, nbf: 1700000000, vc});
        const jwt = input + "." + sign(null, Buffer.from(input), privateKey).toString("base64url");
        console.log(JSON.stringify({jwt, jwk: publicKey.export({format: "jwk"})}));
    """, authority, did], check=True, capture_output=True, text=True)
    proof = json.loads(signature.stdout)
    owner = {"id": authority, "authentication": [{
        "id": authority + "#key", "controller": authority, "type": "JsonWebKey2020", "publicKeyJwk": proof["jwk"]}]}
    issuer = {"id": did, "assertionMethod": [{
        "id": did + "#one", "controller": did, "type": "JsonWebKey2020",
        "publicKeyJwk": {"kty": "OKP", "crv": "Ed25519", "x": public}}]}
    requests = [record_lookups(page, base + target, body) for target, body in [
        (authority, {"didDocument": owner, "didDocumentMetadata": {"linkedResourceMetadata": [{
            "resourceName": "Public birth records", "resourceType": "VerifiableAccreditationToAttest",
            "resourceURI": address, "nextVersionId": None}]}}),
        (address, {"jwt": proof["jwt"]}), (did, {"didDocument": issuer})]]
    page.goto(BASE_URL, wait_until="networkidle")
    about = page.get_by_role("button", name="About QRed", exact=True)
    about.click()
    page.get_by_text("cheqd accreditations", exact=True).click()
    manager = page.locator(".cheqd-manager")
    manager.get_by_label("cheqd accreditation address").fill(authority)
    assert not any(requests)
    manager.get_by_role("button", name="Find accreditations").click()
    manager.get_by_role("combobox").select_option(address)
    assert [len(r) for r in requests] == [1, 0, 0]
    manager.get_by_role("button", name="Check accreditation").click()
    expect(manager).to_contain_text("Example Town Clerk")
    assert [len(r) for r in requests] == [2, 1, 0]
    manager.get_by_label("Your label for the accreditor").fill("Example Registrar")
    manager.get_by_role("button", name="Save with issuer keys").click()
    expect(manager).to_contain_text("saved for offline checks")
    assert [len(r) for r in requests] == [2, 1, 1]
    for calls, target in zip(requests, [authority, address, did]):
        check_requests(calls, base + target, key_id)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")

    page.goto("about:blank")
    page.goto(BASE_URL, wait_until="networkidle")
    guard.block()
    open_file(page, sealed)
    exact = page.get_by_role("region", name="PDF file verification", exact=True)
    expect(exact).to_have_attribute("data-status", "untrusted", timeout=60000)
    page.get_by_role("button", name="Use saved cheqd key offline").click()
    expect(exact).to_have_attribute("data-status", "matched", timeout=30000)
    signer = exact.get_by_role("region", name="Signer information", exact=True)
    for text in [key_id, "saved cheqd key", "According to Example Registrar", "Example Town Clerk",
                 "This accreditation does not cover QRed seals.", "Signer identity unconfirmed."]:
        expect(signer).to_contain_text(text)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.get_by_role("button", name="Finish & clear", exact=True).click()
    about.click()
    page.get_by_text("cheqd accreditations", exact=True).click()
    manager.get_by_role("button", name="Forget source").click()
    expect(manager).not_to_contain_text("Example Registrar")
    assert page.evaluate("localStorage.getItem('qred.cheqd.accreditations.v1')") is None
    assert [len(r) for r in requests] == [2, 1, 1]
    guard.assert_quiet()

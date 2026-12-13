"""Remember only a verified public key, then recognize it offline in a fresh tab."""
import json
from datetime import datetime

from playwright.sync_api import expect

from browser_helpers import BASE_URL, OfflineNetworkGuard, wait_for_offline_resources
from signing_key_support import check_prompt, check_requests, issue_pdf, open_file, record_lookups


def _personal_entries(page):
    local, session = page.evaluate("() => [{...localStorage}, {...sessionStorage}]")
    assert not session
    raw = local.pop("qred.remembered-keys.v1", "[]")
    assert all(key.startswith("qred.registry.") for key in local)
    return json.loads(raw)


def _button(region, label):
    return region.get_by_role("button", name=label, exact=True)


def test_saved_signer_reopens_offline_and_requires_consent_to_recheck(page, tmp_path):
    guard = OfflineNetworkGuard(page.context)
    host = "records.example"
    did = "did:web:" + host + ":fictional"
    method = did + "#one"
    url = "https://" + host + "/fictional/did.json"
    public, sealed, key_id = issue_pdf(page, tmp_path, method)
    document = {
        "id": did, "assertionMethod": [method],
        "verificationMethod": [{
            "id": method, "controller": did, "type": "JsonWebKey2020",
            "publicKeyJwk": {"kty": "OKP", "crv": "Ed25519", "x": public},
        }],
    }
    requests = record_lookups(page, url, document)
    page.goto("about:blank")
    page.set_viewport_size({"width": 360, "height": 800})
    page.goto(BASE_URL, wait_until="networkidle")
    open_file(page, sealed)
    exact = page.get_by_role("region", name="PDF file verification", exact=True)
    expect(exact).to_have_attribute("data-status", "untrusted", timeout=60000)
    remember = _button(page, "Remember this signing key")
    expect(remember).to_have_count(0)
    assert not requests
    _button(page, "Look up key").click()
    expect(exact).to_have_attribute("data-status", "matched", timeout=30000)
    expect(exact).to_contain_text("Signature matches a key from did:web")
    assert not _personal_entries(page)
    remember.click()
    expect(exact).to_contain_text("Anyone using this browser profile")
    label = "Fictional records office"
    page.get_by_label("Your label for this key").fill(label)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    _button(exact, "Save key").click()
    expect(exact).to_contain_text("Your label · " + label)
    saved, = _personal_entries(page)
    assert datetime.fromisoformat(saved["savedAt"].replace("Z", "+00:00")).tzinfo is not None
    assert saved == {"label": label, "publicKey": public, "host": host, "provider": "did:web",
                     "savedAt": saved["savedAt"]}
    _button(page, "Finish & clear").click()
    expect(page.locator("body")).not_to_contain_text(label)
    wait_for_offline_resources(page, pdf=True)
    assert len(requests) == 1

    # An empty JS heap and no network rule out accidentally reusing a live lookup or the sealer's key.
    page.goto("about:blank")
    tab = page.context.new_page()
    tab.set_viewport_size({"width": 360, "height": 800})
    tab.goto(BASE_URL, wait_until="networkidle")
    expect(_button(tab, "File")).to_be_visible(timeout=15000)
    guard.block()
    open_file(tab, sealed)
    exact = tab.get_by_role("region", name="PDF file verification", exact=True)
    expect(exact).to_have_attribute("data-status", "matched", timeout=60000)
    expect(exact).to_contain_text("Signature verified with a key remembered in this browser")
    expect(exact).to_contain_text("Current ownership and authority are unconfirmed")
    expect(exact).not_to_contain_text("Signature matches a key from")
    expect(exact).to_contain_text("Your label · " + label)
    expect(exact).to_contain_text(key_id)
    assert len(requests) == 1
    guard.assert_quiet()
    _button(exact, "Rename").click()
    renamed = "Private label 381"
    tab.get_by_label("Your label for this key").fill(renamed)
    _button(exact, "Save label").click()
    expect(exact).to_contain_text("Your label · " + renamed)
    assert _personal_entries(tab) == [{**saved, "label": renamed}]
    guard.allow_resources()
    exact.locator("summary").filter(has_text="Recheck key online").click()
    prompt = exact.get_by_role("region", name="Online key lookup")
    check_prompt(prompt, "did:web", url, did)
    _button(prompt, "Continue offline").click()
    _button(exact, "Show online lookup").click()
    assert len(requests) == 1
    _button(prompt, "Look up key").click()
    expect(exact).to_contain_text("Signature matches a key from did:web", timeout=30000)
    expect(exact).to_contain_text("Your label · " + renamed)
    assert len(requests) == 2

    _button(tab, "Finish & clear").click()
    _button(tab, "About QRed").click()
    tab.locator("summary").filter(has_text="Remembered signing keys").click()
    saved_keys = tab.locator("details").filter(has_text="Remembered signing keys")
    expect(saved_keys).to_contain_text("Your label · " + renamed)
    _button(saved_keys, "Forget").click()
    _button(saved_keys, "Forget key").click()
    expect(saved_keys).to_contain_text("No signing keys saved")
    assert not _personal_entries(tab)
    tab.goto("about:blank")
    tab.goto(BASE_URL, wait_until="networkidle")
    open_file(tab, sealed)
    expect(exact).to_have_attribute("data-status", "untrusted", timeout=60000)
    expect(_button(tab, "Look up key")).to_be_visible()
    expect(tab.locator("body")).not_to_contain_text(renamed)
    assert len(requests) == 2
    check_requests(requests, url, key_id)
    assert all(renamed not in str(headers) and label not in str(headers) for _, _, _, headers in requests)
    guard.assert_quiet()

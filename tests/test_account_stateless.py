"""Exercise real browser cookies and the stateless protocol with synthetic providers.

No live provider account, production authority secret or database is used.
"""

import json
import subprocess
from pathlib import Path

import pytest
from playwright.sync_api import expect


@pytest.fixture(params=["google", "microsoft", "amazon"])
def account_test_bridge(request):
    root = Path(__file__).resolve().parents[1]
    process = subprocess.Popen(
        ["node", str(root / "tests/account_stateless_server.mjs"), request.param],
        cwd=root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        line = process.stdout.readline()
        assert line, process.stderr.read()
        port = json.loads(line)["port"]
        yield f"http://127.0.0.1:{port}/", request.param
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


@pytest.mark.parametrize("mobile,close_blocked", [(False, False), (True, False), (True, True)],
                         ids=["desktop", "mobile", "mobile-blocked-close"])
def test_stateless_account_cookie_handoff_and_offline_verification(
        browser, playwright, account_test_bridge, mobile, close_blocked):
    bridge_url, provider = account_test_bridge
    provider_origin = {"google": "https://accounts.google.com", "microsoft": "https://login.microsoftonline.com", "amazon": "https://www.amazon.com"}[provider]
    context = browser.new_context(service_workers="block",
        **({"viewport": {"width": 430, "height": 932}, "is_mobile": True, "has_touch": True}
           if mobile else {}))
    bridge_client = playwright.request.new_context()
    requests = []

    def local_bridge(route):
        request = route.request
        assert request.url.startswith(("https://qred.test/", provider_origin + "/"))
        requests.append((request.url, request.post_data or ""))
        headers = request.all_headers()
        # Keep the relay's HTTP cookie jar separate. Only cookies actually sent
        # by Chromium to the original HTTPS origin may reach the Worker.
        response = bridge_client.fetch(
            bridge_url, method=request.method, data=request.post_data_buffer,
            headers={**headers, "cookie": headers.get("cookie", ""), "x-qred-test-url": request.url},
            max_redirects=0,
        )
        route.fulfill(response=response)

    try:
        context.route("**/*", local_bridge)
        page = context.new_page()
        page.goto("https://qred.test/")
        # The first click does PDF preparation and begins a short-lived session.
        # Mobile must NOT open a blank about:blank window before this work ends.
        page.get_by_role("button", name="Seal synthetic document").click()
        expect(page.get_by_role("link", name="Continue to provider")).to_be_visible()
        assert len(context.pages) == 1
        pending = [cookie for cookie in context.cookies() if cookie["name"].startswith("__Host-qred-") and "request-" in cookie["name"]]
        assert len(pending) == 1
        assert pending[0]["httpOnly"] and pending[0]["secure"]
        assert pending[0]["sameSite"] == "Lax"
        assert pending[0]["domain"] == "qred.test"
        assert len(pending[0]["value"].split(".")) == 5  # Encrypted JWE, not readable JWT.
        # Second user gesture follows a native, secure link to the provider.
        # No asynchronous window.open or about:blank placeholder is involved.
        link = page.get_by_role("link", name="Continue to provider")
        assert link.get_attribute("href").startswith(provider_origin + "/")
        assert link.get_attribute("target") == "_blank"
        assert set((link.get_attribute("rel") or "").split()) >= {"noopener", "noreferrer"}
        with context.expect_page() as opened:
            page.get_by_role("link", name="Continue to provider").click()
        popup = opened.value
        popup.wait_for_url(provider_origin + "/**")
        # A normal native link is still used for Google/Microsoft. Amazon's
        # tab is opened directly by script on the same click so Android Chrome
        # can treat its later callback as script-closable.
        if provider == "amazon":
            assert page.evaluate("window.__qredAmazonDirectOpen === true")
        else:
            assert page.evaluate("window.__qredAmazonDirectOpen === undefined")
        expect(popup.get_by_role("button", name="Continue")).to_be_visible()
        assert popup.evaluate("window.opener === null")
        assert len(context.pages) == 2
        if close_blocked:
            # Give the callback a chance to paint before trying to close. Otherwise a
            # stalled tab can still look like the provider's account picker.
            popup.add_init_script("""
                window.__closeAttempts = [];
                let frame = false;
                requestAnimationFrame(() => { frame = true; });
                Object.defineProperty(window, 'close', { configurable: true, value: () => {
                    window.__closeAttempts.push({frame, status: document.body.innerText});
                }});
            """)
            popup.get_by_role("button", name="Continue").click()
            expect(popup.locator("#close-qred-help")).to_be_visible(timeout=7000)
            # An installed QRed window may have no matching tab in the browser.
            expect(popup.locator("#close-qred-help")).to_contain_text("app switcher")
            expect(popup.locator("#close-qred-help")).to_contain_text("tab switcher")
            attempts = popup.evaluate("window.__closeAttempts")
            assert len(attempts) == 1 and attempts[0]["frame"]
            assert "sign-in completed" in attempts[0]["status"].lower()
            popup.get_by_role("button", name="Try to close sign-in tab").click()
            assert popup.evaluate("window.__closeAttempts.length") == 2
            expect(popup.locator("#close-qred-help")).to_be_visible()
            assert not popup.is_closed()
        else:
            with popup.expect_event("close", timeout=15000):
                popup.get_by_role("button", name="Continue").click()
        expect(page.locator("output")).to_have_attribute("data-status", "valid", timeout=15000)
        if close_blocked:
            # Sealing succeeds even while this tab is still open.
            assert not popup.is_closed()
            popup.close()
        assert context.pages == [page]
        results = json.loads(page.locator("output").text_content())
        assert [result["page_number"] for result in results] == [1, 2, 3]
        assert len({result["timestamp"] for result in results}) == 1
        assert results[1]["evidence"]["visual"]["codebook"] == 1
        assert results[2]["evidence"]["blank"] is True
        assert all(result["identity_authenticated"] and result["identity"]["provider"] == provider for result in results)
        assert not [cookie for cookie in context.cookies() if cookie["name"].startswith("__Host-qred-")]
        wire = json.dumps(requests)
        assert "Synthetic private page" not in wire
        assert results[0]["document_root"] not in wire
        finalizations = [(index, json.loads(body)) for index, (url, body) in enumerate(requests)
                         if url == f"https://qred.test/api/attest/{provider}/finalize"]
        assert len(finalizations) == 1
        final_index, final_request = finalizations[0]
        assert set(final_request) == {"id", "secret", "commitments", "pdfDigest",
                                      "pdfLength", "originalPages", "finalPages"}
        assert final_request["originalPages"] == final_request["finalPages"] == 3
        assert len(final_request["pdfDigest"]) == 43
        assert final_request["pdfLength"] > 32
        attestation_indices = [index for index, (url, _body) in enumerate(requests)
                               if url == f"https://qred.test/api/attest/{provider}"]
        finish_indices = [index for index, (url, _body) in enumerate(requests)
                          if url == f"https://qred.test/api/auth/{provider}/finish"]
        assert len(attestation_indices) == 3 and len(finish_indices) == 1
        assert max(attestation_indices) < final_index < finish_indices[0]
        verifiers = []
        for profile in (() if mobile else ("restricted", "verify")):
            restricted = context.new_page()
            verifiers.append(restricted)
            restricted.goto(f"https://qred.test/restricted?crypto={profile}")
            restricted.wait_for_function("typeof window.recheck === 'function'", timeout=10000)
        context.set_offline(True)
        before_verification = len(requests)
        before = page.evaluate("window.approved()")
        verified = page.evaluate("window.verifyOffline()")
        pages = page.evaluate("window.approved()")
        assert pages["verify"] == before["verify"] + 3 and pages["digest"] >= before["digest"] + 9
        assert all(result["status"] == "VALID" for result in verified)
        issuer = {"organization": "Example Accounts", "domain": "qred.test", "id": "https://qred.test"}
        assert all(result["account_issuer"] == issuer for result in verified)
        exact = page.evaluate("window.verifyFileOffline()")
        assert exact == {"status": "matched", "mode": 4, "originalPages": 3,
                         "finalPages": 3, "hasAuthenticatedFile": True}
        changed = page.evaluate("window.verifyFileOffline(true)")
        assert changed["status"] == "invalid" and not changed["hasAuthenticatedFile"]
        checked = page.evaluate("window.approved()")
        assert checked["verify"] == pages["verify"] + 8 and checked["digest"] > pages["digest"]
        assert all(checked[op] == 0 for op in ("generate", "derive", "sign"))
        for restricted in verifiers:
            # Verify real v4 signatures in an independent Go session with only the test build's pinned public key.
            result = restricted.evaluate("input => window.recheck(input)", page.evaluate("window.testRecords()"))
            assert result["pages"] == verified
            assert result["original"] == "matched" and result["altered"] == "invalid"
            assert not result["accountSealingAvailable"]
            assert result["requests"]["verify"] == 7 and result["requests"]["digest"] > 1
            assert all(result["requests"][op] == 0 for op in ("generate", "sign", "derive"))
        assert len(requests) == before_verification
    finally:
        context.close()
        bridge_client.dispose()



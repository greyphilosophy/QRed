"""Browser key generation, import, and signature verification."""

import os
import json
import subprocess
from pathlib import Path
import pytest
from playwright.sync_api import Page, expect
from browser_helpers import (
    BASE_URL, OfflineNetworkGuard, choose_layout, prepare_text_for_offline,
    show_file_inputs, show_seal_details, show_sealer, stamp_and_save,
    wait_for_offline_resources,
)
from deployment_helpers import (
    DEMO_PRIVATE_KEY,
    DEMO_PUBLIC_KEY,
    _extract_seal_result,
    _upload_and_seal,
    _verify_seal_with_seal_strings,
    pdf_dir,
    simple_pdf_path,
)


class TestKeyGenerationImportAndSignatureVerification:
    """T4: Key generation/import and signature verification."""

    @pytest.mark.parametrize("viewport_width", [1280, 390], ids=["desktop", "mobile"])
    def test_generate_download_restore_stamp_and_verify(self, page: Page, simple_pdf_path: str, tmp_path, viewport_width):
        """Generate in a real browser, reuse the downloaded seed, and verify a stamped PDF."""
        import re

        page.set_viewport_size({"width": viewport_width, "height": 844})
        page.add_init_script("window.__qredTestMode = true;")
        base_url = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        page.goto(base_url, wait_until="networkidle")
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        private_input = page.get_by_label("Private Key", exact=True)
        public_input = page.get_by_label("Public Key", exact=True)
        expect(private_input).to_have_value("")
        expect(public_input).to_have_count(0)

        # The evaluation starts one in-memory Wasm worker. Require zero network
        # requests in either build and no worker fetch in the ordinary build.
        evaluation = page.get_by_text("Evaluation only.", exact=False).count() > 0
        if not evaluation:
            # First installation can outlast networkidle. Scanner warm-up fetches the public verifier first.
            page.wait_for_function(r"""() => performance.getEntriesByType("resource").some(
                entry => /\/assets\/photoScan\.worker-[\w-]+\.js$/.test(entry.name))""")
        requests = []
        page.on("request", lambda request: requests.append(request))
        page.get_by_role("button", name="Generate key pair", exact=True).click()
        expect(page.locator("#signing-key-status")).to_contain_text("Key pair generated.")
        generated_private = private_input.input_value()
        page.wait_for_function("window.__qredPublicKeys && window.__qredPublicKeys.length === 43")
        generated_public = page.evaluate("window.__qredPublicKeys")
        assert re.fullmatch(r"[A-Za-z0-9_-]{43}", generated_private)
        assert re.fullmatch(r"[A-Za-z0-9_-]{43}", generated_public)
        expect(private_input).to_have_attribute("type", "password")

        for kind, expected in [("private", generated_private), ("public", generated_public)]:
            with page.expect_download() as download_info:
                page.get_by_role("button", name=f"Save {kind} key", exact=True).click()
            download = download_info.value
            assert download.suggested_filename == f"qred-ed25519-{kind}-key.txt"
            path = tmp_path / download.suggested_filename
            download.save_as(path)
            assert path.read_text().strip() == expected
        assert generated_private not in (tmp_path / "qred-ed25519-public-key.txt").read_text()
        if evaluation:
            assert len(requests) <= 1 and all(
                request.method == "GET" and request.url.startswith(f"blob:{base_url}/") for request in requests
            )
        else:
            assert not requests, "Key generation and downloads must stay local"
        assert page.evaluate("JSON.stringify([localStorage, sessionStorage])").find(generated_private) == -1

        # Closing clears the keys. The private download restores the same identity.
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        page.get_by_role("button", name="Seal PDF").click()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        expect(private_input).to_have_value("")
        expect(public_input).to_have_count(0)
        page.get_by_label("Open private key file", exact=True).set_input_files(tmp_path / "qred-ed25519-private-key.txt")
        expect(page.locator("#signing-key-status")).to_contain_text("Private key opened. Matching public key derived.")
        expect(private_input).to_have_value(generated_private)
        expect(private_input).to_have_attribute("type", "password")
        page.wait_for_function("key => window.__qredPublicKeys === key", arg=generated_public)
        expect(page.get_by_label("Issuer public key", exact=True)).to_have_count(0)

        page.get_by_label("Open PDF", exact=True).set_input_files(simple_pdf_path)
        choose_layout(page, "legal-footer")
        with page.expect_download(timeout=60_000) as download_info:
            page.get_by_role("button", name="Seal and save PDF", exact=True).click()
        sealed_path = tmp_path / download_info.value.suggested_filename
        download_info.value.save_as(sealed_path)
        assert sealed_path.read_bytes().startswith(b"%PDF-")
        seal_result = _extract_seal_result(page)
        assert seal_result["seal_strings"]
        footer = tmp_path / "generated-key-footer"
        subprocess.run(["pdftoppm", "-f", "1", "-singlefile", "-r", "200",
                        "-x", "0", "-y", "2200", "-W", "1700", "-H", "600",
                        "-png", str(sealed_path), str(footer)], check=True, capture_output=True)
        show_file_inputs(page)
        page.get_by_label("Choose QR image", exact=True).set_input_files(footer.with_suffix(".png"))
        page.get_by_label("Open issuer public key file", exact=True).set_input_files(tmp_path / "qred-ed25519-public-key.txt")
        show_seal_details(page)
        expect(page.get_by_role("heading", name="Seal authenticated", exact=True)).to_be_visible(timeout=20000)
        expect(page.locator(".verification-result pre")).to_contain_text("Testing client-side sealing")
        for request in requests:
            assert generated_private not in request.url
            assert generated_private not in (request.post_data or "")

        # The standalone verifier accepts the same public-key file from an issuer.
        page.goto(f"{base_url}/verifier.html", wait_until="networkidle")
        expect(page.get_by_label("Issuer public key", exact=True)).to_have_count(0)
        expect(page.get_by_label("Open issuer public key file", exact=True)).to_be_hidden()
        page.evaluate("seals => window.__qredTestVerify(seals)", seal_result["seal_strings"])
        expect(page.locator("#resultStatus")).to_have_text("UNVERIFIED")
        page.get_by_label("Open issuer public key file", exact=True).set_input_files(tmp_path / "qred-ed25519-public-key.txt")
        expect(page.locator("#resultStatus")).to_have_text("Seal authenticated")
        expect(page.locator("#resultContent")).to_contain_text("Testing client-side sealing")

    @pytest.mark.parametrize("profile,version,receipt", [
        ("ML-DSA-44", "7", b"%QRED-FINAL-PDF-3 "),
        ("ML-DSA-65", "6", b"%QRED-FINAL-PDF-2 "),
        ("FALCON-MRM-512", "9", b"%QRED-FINAL-PDF-5 "),
        ("FALCON-MRM-1024", "8", b"%QRED-FINAL-PDF-4 "),
    ], ids=["ML-DSA-44", "ML-DSA-65", "FALCON-MRM-512", "FALCON-MRM-1024"])
    def test_post_quantum_key_files_and_exact_pdf_offline(self, context, simple_pdf_path, tmp_path, profile, version, receipt):
        """Recover one or more seals from PDF pixels before supplying the trusted key."""
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        # A passing round trip alone cannot tell us whether QRed used Web Crypto.
        # Count actual operations without retaining any keys, messages or signatures.
        native = page.evaluate("""name => {
            const calls = window.mlDsaCalls = {generateKey: 0, getPublicKey: 0, sign: 0, verify: 0};
            if (name.startsWith("FALCON-MRM-")) return false;
            const supported = Object.keys(calls).every(op => SubtleCrypto.supports?.(op, name));
            if (!supported) return false;
            for (const op of Object.keys(calls)) {
                const original = crypto.subtle[op].bind(crypto.subtle);
                crypto.subtle[op] = (...args) => {
                    const algo = op === "getPublicKey" ? args[0].algorithm : args[0];
                    if ((algo.name || algo) === name) calls[op]++;
                    return original(...args);
                };
            }
            return true;
        }""", profile)
        show_sealer(page)
        private_mode = page.get_by_role("button", name="Private key (offline)", exact=True)
        private_mode.click()
        algorithm = page.get_by_label("New key algorithm", exact=True)
        expect(algorithm).to_have_value("Ed25519")
        algorithm.select_option(profile)
        if profile.startswith("FALCON-MRM-"):
            expect(page.locator("#signing-algorithm-help")).to_contain_text("Experimental message recovery")
            expect(page.locator("#signing-issuer-did")).to_have_count(0)
        page.get_by_role("button", name="Generate key pair", exact=True).click()
        status = page.locator("#signing-key-status")
        expect(status).to_contain_text("Key pair generated.")
        for kind in ("private", "public"):
            with page.expect_download() as download:
                page.get_by_role("button", name=f"Save {kind} key", exact=True).click()
            assert download.value.suggested_filename == f"qred-{profile.lower()}-{kind}-key.txt"
            download.value.save_as(tmp_path / download.value.suggested_filename)

        page.get_by_role("button", name="Finish & clear", exact=True).click()
        show_sealer(page)
        private_mode.click()
        page.get_by_label("Open private key file", exact=True).set_input_files(tmp_path / f"qred-{profile.lower()}-private-key.txt")
        expect(status).to_contain_text("Private key opened.")
        expect(algorithm).to_have_value(profile)
        # Changing the next key's settings must leave the imported pair in force.
        algorithm.select_option("ML-DSA-65" if profile == "ML-DSA-44" else "ML-DSA-44")
        expect(page.get_by_text(f"Signing with {profile}.", exact=True)).to_be_visible()
        page.get_by_label("Open PDF", exact=True).set_input_files(simple_pdf_path)
        page.get_by_role("button", name="Edit page layouts").click()
        expect(page.get_by_role("img", name="Original page 1")).to_be_visible()
        layout = page.get_by_role("combobox", name="Seal on this page")
        for mode in ("visible", "pale"):
            expect(layout.locator(f'option[value="{mode}"]')).to_have_js_property("disabled", profile == "ML-DSA-65")
        expect(layout.locator('option[value="seal-sheets"]')).to_be_enabled()
        page.get_by_role("button", name="Cancel", exact=True).click()
        sealed, result = stamp_and_save(page, simple_pdf_path, tmp_path / "sealed.pdf")
        assert result["algorithm"] == profile
        assert result["version"] == version
        if profile in ("ML-DSA-44", "FALCON-MRM-512", "FALCON-MRM-1024"):
            assert len(result["seals"]) == 1
        else:
            assert len(result["seals"]) >= 2
        assert receipt in sealed.read_bytes()
        if native:
            calls = page.evaluate("window.mlDsaCalls")
            assert calls["generateKey"] == 1
            assert calls["getPublicKey"] >= 1
            assert calls["sign"] >= 2  # The page and final receipt use separate signatures.
        page.get_by_role("button", name="Finish & clear", exact=True).click()

        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True)
        show_file_inputs(page)
        show_seal_details(page)
        if profile.startswith("FALCON-MRM-"):
            standalone = context.new_page()
            standalone.goto(BASE_URL + "/verify.htm", wait_until="networkidle")
            show_file_inputs(standalone)
        guard.block()
        page.get_by_label("Open PDF to verify", exact=True).set_input_files(sealed)
        proof = page.get_by_role("region", name="PDF file verification", exact=True)
        expect(proof).to_have_attribute("data-status", "untrusted", timeout=90000)
        if profile in ("ML-DSA-44", "FALCON-MRM-512", "FALCON-MRM-1024"):
            expect(page.get_by_text("Found 1 QRed seal across 1 of 1 PDF pages.", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="UNVERIFIED", exact=True)).to_be_visible()
        key_picker = page.get_by_label("Open issuer public key file", exact=True)
        expect(key_picker).to_be_visible()
        if profile.startswith("FALCON-MRM-"):
            expect(page.locator(".verification-result pre")).to_have_count(0)
        page.evaluate("window.mlDsaCalls.verify = 0")
        key_picker.set_input_files(tmp_path / f"qred-{profile.lower()}-public-key.txt")
        expect(proof).to_have_attribute("data-status", "matched", timeout=30000)
        if native:
            assert page.evaluate("window.mlDsaCalls.verify") >= 2
        signer = proof.get_by_role("region", name="Signer information")
        expect(signer).to_contain_text(result["key_id"])
        expect(signer).to_contain_text(profile)
        if profile.startswith("FALCON-MRM-"):
            expect(signer).to_contain_text("Experimental message recovery")
        expect(page.locator(".verification-result pre")).to_contain_text("Testing client-side sealing")

        # A previously matched PDF must lose that verdict when the recipient
        # selects an unrelated Ed25519 key for the same collected QR records.
        key_picker.set_input_files({"name": "other.txt", "mimeType": "text/plain", "buffer": DEMO_PUBLIC_KEY.encode()})
        expect(proof).to_have_attribute("data-status", "untrusted")
        expect(page.get_by_role("heading", name="INVALID", exact=True)).to_be_visible()
        if profile.startswith("FALCON-MRM-"):
            expect(page.locator(".verification-result pre")).to_have_count(0)
            standalone.get_by_label("Open PDF to verify", exact=True).set_input_files(sealed)
            standalone_proof = standalone.get_by_role("region", name="PDF file verification", exact=True)
            expect(standalone_proof).to_have_attribute("data-status", "untrusted", timeout=90000)
            standalone.get_by_label("Open issuer public key file", exact=True).set_input_files(
                tmp_path / f"qred-{profile.lower()}-public-key.txt")
            expect(standalone_proof).to_have_attribute("data-status", "matched", timeout=30000)
            expect(standalone.locator("#resultContent")).to_contain_text("Testing client-side sealing")
        guard.assert_quiet()

    def test_external_p256_pem_offline(self, context, simple_pdf_path, tmp_path):
        """Import external signing keys and verify the actual PDF on both routes offline."""
        subprocess.run(["node", "--input-type=module", "-e", """
            import { generateKeyPairSync } from "node:crypto";
            import { writeFileSync } from "node:fs";
            const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
            const other = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
            const secret = { type: "pkcs8", format: "pem" };
            writeFileSync("sign.pem", pair.privateKey.export(secret), { mode: 0o600 });
            writeFileSync("wrong.pem", other.privateKey.export(secret), { mode: 0o600 });
            writeFileSync("encrypted.pem", pair.privateKey.export({ ...secret,
              cipher: "aes-256-cbc", passphrase: "fictional" }), { mode: 0o600 });
            writeFileSync("verify.pem", pair.publicKey.export({ type: "spki", format: "pem" }));
        """], cwd=tmp_path, check=True)
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True)
        standalone = context.new_page()
        standalone.goto(BASE_URL + "/verify.htm", wait_until="networkidle")
        show_file_inputs(standalone)
        guard.block()
        show_sealer(page)
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        picker = page.get_by_label("Open private key file", exact=True)
        for bad in ("wrong.pem", "encrypted.pem", "verify.pem"):
            picker.set_input_files(tmp_path / bad)
            expect(page.locator("#signing-key-status")).to_contain_text("Key import failed")
            expect(page.get_by_label("Private Key", exact=True)).to_have_value("")
        picker.set_input_files(tmp_path / "sign.pem")
        expect(page.get_by_text("Signing with ECDSA-P256.", exact=True)).to_be_visible()
        expect(page.locator("#signing-issuer-did")).to_have_count(0)
        sealed, result = stamp_and_save(page, simple_pdf_path, tmp_path / "sealed.pdf")
        assert result["algorithm"] == "ECDSA-P256" and result["version"] == "A"
        assert b"%QRED-FINAL-PDF-6 " in sealed.read_bytes()
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        show_file_inputs(page)
        show_seal_details(page)
        for reader in (page, standalone):
            reader.get_by_label("Open PDF to verify", exact=True).set_input_files(sealed)
            proof = reader.get_by_role("region", name="PDF file verification", exact=True)
            expect(proof).to_have_attribute("data-status", "untrusted", timeout=90000)
            reader.get_by_label("Open issuer public key file", exact=True).set_input_files(tmp_path / "verify.pem")
            expect(proof).to_have_attribute("data-status", "matched", timeout=30000)
            expect(proof).to_contain_text("ECDSA-P256")
        guard.assert_quiet()

    def test_extra_key_input_stays_local_and_never_replaces_browser_randomness(self, browser):
        """Exercise keyboard, pointer and touch input on a narrow screen with synthetic keys."""
        context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True)
        try:
            guard = OfflineNetworkGuard(context)
            page = context.new_page()
            page.goto(BASE_URL, wait_until="networkidle")
            wait_for_offline_resources(page)
            show_sealer(page)
            page.get_by_role("button", name="Private key (offline)", exact=True).click()
            guard.block()
            toggle = page.get_by_label("Add movement (optional)")
            pad = page.get_by_role("button", name="Movement pad")
            generate = page.get_by_role("button", name="Generate key pair")
            algorithm = page.get_by_label("New key algorithm")
            status = page.locator("#signing-key-status")
            private = page.get_by_label("Private Key", exact=True)
            expect(toggle).not_to_be_checked()
            expect(pad).to_have_count(0)
            toggle.check()
            expect(generate).to_be_disabled()
            pad.dispatch_event("pointerdown", {"buttons": 1})
            expect(generate).to_be_disabled()
            pad.press("Space")
            expect(generate).to_be_enabled()
            toggle.uncheck()
            toggle.check()
            expect(generate).to_be_disabled()
            pad.tap()
            expect(generate).to_be_enabled()
            algorithm.select_option("ML-DSA-44")
            expect(toggle).not_to_be_checked()
            toggle.check()
            expect(generate).to_be_disabled()
            pad.hover()
            page.mouse.down()
            box = pad.bounding_box()
            page.mouse.move(box["x"] + 10, box["y"] + 10, steps=6)
            page.mouse.up()
            expect(generate).to_be_enabled()
            page.evaluate("""() => {
                const original = crypto.getRandomValues.bind(crypto);
                window.requests = 0;
                crypto.getRandomValues = bytes => {
                    if (bytes.length === 32 && ++window.requests === 1) throw Error("private diagnostic");
                    return original(bytes);
                };
            }""")
            generate.click()
            expect(status).to_contain_text("Secure randomness is unavailable")
            expect(status).not_to_contain_text("private diagnostic")
            expect(private).to_have_value("")
            expect(toggle).not_to_be_checked()
            toggle.check()
            expect(generate).to_be_disabled()
            pad.tap()
            generate.click()
            expect(status).to_contain_text("Key pair generated.")
            expect(toggle).not_to_be_checked()
            expect(page.get_by_text("Signing with ML-DSA-44.", exact=True)).to_be_visible()
            assert page.evaluate("window.requests") == 2
            assert page.evaluate("""() => {
              const key = document.querySelector('#signing-private-key').value;
              return key.startsWith('QRed-ML-DSA-44-private:') &&
                !JSON.stringify([sessionStorage, localStorage]).includes(key);
            }""")
            guard.assert_quiet()
        finally:
            context.close()

    def test_paired_movement_study(self, browser):
        """Use fictional input only. The public archive stays outside CI and the application."""
        context = browser.new_context(offline=True)
        try:
            page = context.new_page()
            requests = []
            page.on("request", lambda request: requests.append(request.url))
            study = Path(__file__).resolve().parents[1] / "frontend/scripts/entropy/movement.html"
            page.goto(study.as_uri())
            # Check both tails against independent beta quantiles. Seeding a
            # recurrence with (1-p)**n underflows near 120 repeats and inflates
            # the estimate. Zero repeats cannot establish unlimited entropy.
            for hits, count, expected in [(0, 120, .043192105349), (1, 79, .090316012824),
                                          (42, 120, .470605849788), (119, 120, .999958229691),
                                          (120, 120, 1)]:
                rate = page.evaluate("([x,n]) => upperRepeatRate(x,n)", [hits, count])
                assert rate == pytest.approx(expected, abs=1e-10, rel=0)
            assert page.evaluate("describe(1, 79)").endswith("1.73 bits per gesture.")
            assert page.evaluate("describe(42, 120)").endswith("0.54 bits per gesture.")
            assert page.evaluate("describe(0, 0)") == "No usable pairs."

            def drag(dx, start):
                return [f"{start},Left,Pressed,0,0"] + [
                    f"{start+i},Left,Drag,{dx*i},0" for i in range(1, 9)
                ] + [f"{start+9},Left,Released,0,0"]

            def pattern(*strokes):
                rows = ["time,button,state,x,y"] + [row for stroke in strokes for row in stroke]
                return page.evaluate("csv => firstPattern(csv)", "\n".join(rows))

            # Time, speed and extra trials must not manufacture differences.
            assert pattern(drag(1, 10)) == pattern(drag(3, 1000), drag(-1, 2000))
            assert pattern(drag(1, 10)) != pattern(drag(-1, 10))
            assert pattern(drag(1, 10)[:-1]) is None
            assert pattern(drag(13, 10)) is None
            assert pattern(drag(13, 10), drag(1, 30)) == pattern(drag(1, 10))
            page.locator("#archive").set_input_files({"name": "bad.zip", "mimeType": "application/zip", "buffer": b"invalid"})
            expect(page.locator("#report")).to_contain_text("Unable to reproduce")
            assert requests == [study.as_uri()]
        finally:
            context.close()

    def test_ml_dsa_randomness_failure_stops_pdf_download(self, context, simple_pdf_path, tmp_path):
        """A signed page is insufficient when randomness fails for the final receipt."""
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True)
        show_sealer(page)
        guard.block()
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("New key algorithm", exact=True).select_option("ML-DSA-44")
        generate = page.get_by_role("button", name="Generate key pair", exact=True)
        generate.click()
        status = page.locator("#signing-key-status")
        expect(status).to_contain_text("Key pair generated.")
        key = tmp_path / "qred-ml-dsa-44-private-key.txt"
        with page.expect_download() as saved:
            page.get_by_role("button", name="Save private key", exact=True).click()
        saved.value.save_as(key)
        page.get_by_role("button", name="Finish & clear", exact=True).click()
        show_sealer(page)
        page.get_by_role("button", name="Private key (offline)", exact=True).click()
        page.get_by_label("New key algorithm", exact=True).select_option("ML-DSA-44")
        downloads = []
        page.on("download", lambda _: downloads.append(True))
        page.evaluate("""() => {
            const supports = SubtleCrypto.supports?.bind(SubtleCrypto);
            SubtleCrypto.supports = (op, name) => name === "ML-DSA-44" ? false : supports?.(op, name);
            const source = crypto.getRandomValues.bind(crypto);
            window.allowedRequests = 0;
            window.requests = 0;
            crypto.getRandomValues = bytes => {
                if (bytes.length === 32 && ++window.requests > window.allowedRequests) {
                    throw Error("private source diagnostic");
                }
                return source(bytes);
            };
        }""")
        generate.click()
        expect(status).to_contain_text("Secure randomness is unavailable")
        expect(page.get_by_label("Private Key", exact=True)).to_have_value("")
        page.get_by_label("Open private key file", exact=True).set_input_files(key)
        expect(status).to_contain_text("Private key opened.")
        assert page.evaluate("window.requests") == 1
        page.get_by_label("Open PDF", exact=True).set_input_files(simple_pdf_path)
        page.evaluate("window.requests = 0; window.allowedRequests = 1")
        page.get_by_role("button", name="Seal and save PDF", exact=True).click()
        result = page.locator("#stamp-result")
        expect(result).to_contain_text("Secure randomness is unavailable", timeout=60000)
        expect(result).not_to_contain_text("private source diagnostic")
        assert page.evaluate("window.requests") == 2
        assert not downloads
        guard.assert_quiet()

    def test_seal_with_custom_private_key(self, page: Page, simple_pdf_path: str):
        """Seal using a user-provided private key (not from server)."""
        sealed, seal_result = _upload_and_seal(
            page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY
        )
        assert os.path.exists(sealed), "PDF sealed with custom private key was not downloaded"

    def test_public_key_only_from_server(self, page: Page):
        """The static server does not serve /api/keys/default as JSON — it returns 404 or HTML.
        
        When the Cloudflare Worker is deployed, /api/keys/default returns public_key only.
        In static mode (local dev / CI), the endpoint does not exist.
        """
        BASE_URL = os.environ.get("QRED_BASE_URL", "http://localhost:3000")
        
        response = page.goto(f"{BASE_URL}/api/keys/default", wait_until="domcontentloaded", timeout=10_000)
        assert response is not None
        
        # In static mode, the file doesn't exist → 404
        # In Cloudflare mode, it returns JSON with public_key only
        ct = response.headers.get("content-type", "")
        status = response.status
        
        if "json" in ct:
            # Cloudflare Worker mode
            data = response.json()
            assert "public_key" in data, "Public key should be returned"
            assert "private_key" not in data, "Private key should NOT be returned by the server"
        else:
            # Static server mode — no Worker, returns 404 HTML or index.html
            assert status != 200 or "html" in ct or "text" in ct, \
                f"/api/keys/default should not return JSON in static mode, got status {status}, ct={ct}"

    def test_custom_key_verification(self, page: Page, simple_pdf_path: str):
        """Seal with custom key and verify the seal."""
        sealed, seal_result = _upload_and_seal(
            page, simple_pdf_path, private_key=DEMO_PRIVATE_KEY
        )
        
        # Use the actual seal strings with known public key for verification
        verified = _verify_seal_with_seal_strings(
            page, seal_result, seal_result.get('document_id', ''), DEMO_PUBLIC_KEY
        )
        assert verified, "Verification failed for seal with custom key"

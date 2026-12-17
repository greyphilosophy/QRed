"""Browser wallet signing using a disposable EIP-1193 provider and real signatures."""

import json
import subprocess
from pathlib import Path

from playwright.sync_api import expect
from reportlab.pdfgen import canvas

from browser_helpers import (
    BASE_URL, OfflineNetworkGuard, choose_layout, prepare_text_for_offline,
    show_file_inputs, show_sealer, stamp_and_save, wait_for_offline_resources,
)

ADDRESS = "0x17c5185167401ed00cf5f5b2fc97d9bbfdb7d025"


def sign_request(request):
    """Simulate only the wallet boundary. QRed must make, print, scan and verify the real seals."""
    return subprocess.run(["node", "--input-type=module", "-e", """
        import { readFileSync } from "node:fs";
        import { secp256k1 } from "@noble/curves/secp256k1.js";
        import { walletDigest } from "./src/walletSignature.js";
        const payload = JSON.parse(readFileSync(0, "utf8"));
        const key = new Uint8Array(32).fill(0x42);
        const signature = secp256k1.sign(walletDigest(payload), key, { format: "recovered", prehash: false });
        process.stdout.write("0x" + Buffer.from([...signature.slice(1), signature[0] + 27]).toString("hex"));
    """], cwd=Path(__file__).resolve().parents[1] / "frontend", input=json.dumps(request),
        capture_output=True, check=True, text=True).stdout


def connect(page):
    page.expose_function("signTestRequest", sign_request)
    page.evaluate("""address => {
        const methods = window.walletCalls = [];
        const requests = window.walletMessages = [];
        const provider = { async request({method,params}) {
            methods.push(method);
            if (method === "eth_chainId") return "0x1";
            if (["eth_requestAccounts","eth_accounts"].includes(method)) return [address];
            if (method !== "eth_signTypedData_v4" || params[0] !== address) throw Error("Unexpected request");
            const data = JSON.parse(params[1]);
            requests.push(data);
            if (data.primaryType === "QRedFinalPDF" && window.declineFile) throw {code:4001};
            return window.signTestRequest(data);
        }};
        const other = {request() { methods.push("other wallet"); throw Error("Wrong wallet"); }};
        window.addEventListener("eip6963:requestProvider", () => {
            for (const [name, wallet] of [["Other wallet",other],["MetaMask",provider]]) {
                window.dispatchEvent(new CustomEvent("eip6963:announceProvider", {detail:{info:{name},provider:wallet}}));
            }
        });
    }""", ADDRESS)
    show_sealer(page)
    page.get_by_role("button", name="Sign with wallet", exact=True).click()
    page.get_by_label("Browser wallet", exact=True).select_option(index=1)
    assert page.evaluate("window.walletCalls") == []
    page.get_by_role("button", name="Connect wallet", exact=True).click()
    expect(page.get_by_text(ADDRESS, exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def test_wallet_document_and_receipt_offline(browser, tmp_path):
    doc = tmp_path / "private-invoice.pdf"
    pdf = canvas.Canvas(str(doc), pagesize=(612, 792))
    for i in range(1, 4):
        pdf.setFont("Helvetica", 24)
        pdf.drawString(60, 700, f"Private invoice {i} for 123.45")
        pdf.showPage()
    pdf.save()
    context = browser.new_context(service_workers="allow", viewport={"width": 390, "height": 844})
    try:
        guard = OfflineNetworkGuard(context)
        page = context.new_page()
        page.goto(BASE_URL, wait_until="networkidle")
        prepare_text_for_offline(page)
        wait_for_offline_resources(page, pdf=True)
        readers = [context.new_page(), context.new_page()]
        for reader, path in zip(readers, ["/", "/verify.htm"]):
            reader.goto(BASE_URL + path, wait_until="networkidle")
            show_file_inputs(reader)
        guard.block()
        connect(page)
        choose_layout(page, "seal-sheets")
        sealed, result = stamp_and_save(page, str(doc), tmp_path / "sealed.pdf")
        assert result["version"] == "B" and result["page_count"] == 3
        assert b"%QRED-FINAL-PDF-7 " in sealed.read_bytes()
        requests = page.evaluate("window.walletMessages")
        assert [item["primaryType"] for item in requests] == ["QRedDocument", "QRedFinalPDF"]
        for item in requests:
            assert item["message"]["signer"] == ADDRESS
            assert item["message"]["originalPages"] == 3
            assert item["message"]["documentRoot"] == "0x" + result["document_root"]
            assert "invoice" not in json.dumps(item).lower()
            assert "123.45" not in json.dumps(item)
        calls = page.evaluate("window.walletCalls")
        assert calls.count("eth_requestAccounts") == 1
        assert set(calls) == {"eth_requestAccounts", "eth_accounts", "eth_chainId", "eth_signTypedData_v4"}
        for reader in readers:
            reader.get_by_label("Open PDF to verify", exact=True).set_input_files(sealed)
            proof = reader.get_by_role("region", name="PDF file verification", exact=True)
            expect(proof).to_have_attribute("data-status", "matched", timeout=90000)
            info = proof.get_by_role("region", name="Signer information")
            expect(info).to_have_attribute("data-page-count", "3")
            expect(info).to_contain_text(ADDRESS)
            expect(info).to_contain_text("Wallet owner unconfirmed")
        guard.assert_quiet()
    finally:
        context.close()


def test_wallet_refusal_stops_download(page):
    page.goto(BASE_URL, wait_until="networkidle")
    connect(page)
    page.evaluate("window.declineFile = true")
    downloads = []
    page.on("download", lambda event: downloads.append(event))
    page.get_by_label("Open PDF", exact=True).set_input_files(Path(__file__).parent / "fixtures/live-qa-invoice.pdf")
    page.get_by_role("button", name="Seal and save PDF", exact=True).click()
    expect(page.locator("#stamp-result")).to_contain_text("Wallet request declined", timeout=60000)
    assert page.evaluate("window.walletMessages.length") == 2
    assert not downloads

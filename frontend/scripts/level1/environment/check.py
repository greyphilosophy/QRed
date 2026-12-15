"""Exercise the offline worksheet against the isolated managed test run."""

import hashlib
import json
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
FIXTURES = ROOT / "test-artifacts/level1-managed-test"
OUT = ROOT / "test-artifacts/level1-environment"
HTML = OUT / "QRed-Environment.html"


def capture(page):
    with page.expect_download() as item:
        page.click("#save")
    assert item.value.suggested_filename == "QRed-environment.json"
    return json.loads(item.value.path().read_text())


def main():
    if not __debug__:
        raise RuntimeError("Run with Python assertions enabled")
    report = OUT / "evidence.json"
    report.unlink(missing_ok=True)
    subprocess.run(["node", DIR / "build.mjs"], cwd=ROOT, check=True)
    record = json.loads((FIXTURES / "record.json").read_text())
    request = FIXTURES / "QRed-Release.txt"
    profile = json.loads(request.read_text().splitlines()[1])["profile"]
    assert profile["basis"] == "lab"
    with sync_playwright() as api:
        browser = api.chromium.launch()
        context = browser.new_context(offline=True, service_workers="block", viewport={"width": 365, "height": 795})
        page = context.new_page()
        errors, attempts = [], []
        page.on("pageerror", lambda error: errors.append(type(error).__name__))
        context.on("request", lambda r: attempts.append(r.method) if r.url != HTML.as_uri()
                   and not r.url.startswith("blob:") else None)
        context.route("**/*", lambda route: route.continue_() if route.request.url == HTML.as_uri() else route.abort())
        page.goto(HTML.as_uri())
        page.set_input_files("#request", request)
        page.set_input_files("#statement", FIXTURES / "QRed-Distribution.txt")
        expect(page.locator("#save")).to_be_hidden()
        page.set_input_files("#startup", FIXTURES / "QRed-startup.json")
        expect(page.locator("#summary")).to_have_attribute("data-state", "lab-only")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert capture(page)["checks"]["keyPin"] is False
        for field, value in dict(keyId=record["keyId"], statementHash=record["statementHash"],
                                 floor=record["minimum"], systemVersion=profile["systemVersion"],
                                 hardware=profile["hardware"], browserBuild=browser.version).items():
            page.fill(f'[name="{field}"]', str(value))
        page.select_option('[name="engine"]', "V8")
        result = capture(page)
        assert result["status"] == "lab-only" and all(result["checks"].values())
        assert not any(result["attestations"].values()) and not result["deploymentAuthorized"]
        assert not result["validatedDeployment"] and not result["hardwareAttestedByBrowser"]
        assert result["records"]["statementSHA256"] == record["statementHash"]
        assert result["records"]["releaseKeySHA256"] == record["keyId"]
        page.fill('[name="hardware"]', 'PRIVATE-TEST-STRING')
        changed = capture(page)
        assert changed["checks"]["hardwareModel"] is False and "PRIVATE-TEST-STRING" not in json.dumps(changed)
        page.evaluate("Date.now = () => 8640000000000000")
        assert capture(page)["checks"]["timeWindow"] is False
        page.set_input_files("#statement", dict(name="invalid.txt", mimeType="text/plain",
                             buffer=b"<b>SECRET-INPUT</b>"))
        expect(page.locator("#notice")).to_contain_text("Cannot reconcile")
        expect(page.locator("#save")).to_be_hidden()
        assert "SECRET-INPUT" not in page.locator("body").inner_text()
        page.click("#clear")
        assert page.locator("#request").input_value() == ""
        assert page.evaluate("!localStorage.length && !sessionStorage.length")
        context.close()
        browser.close()
        assert not errors and not attempts
    report.write_text(json.dumps(dict(worksheetSHA256=hashlib.sha256(HTML.read_bytes()).hexdigest(),
                                      labReport=result, observedNetworkAttempts=0,
                                      rejected=["changed hardware", "expired release", "invalid statement"]),
                                 indent=2) + "\n")
    print("Offline worksheet checks passed", report)


if __name__ == "__main__":
    main()

"""Prepare a new unsigned lab release entirely offline using managed test fixtures."""

import hashlib
import json
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
FIXTURES = ROOT / "test-artifacts/level1-managed-test"
OUT = ROOT / "test-artifacts/level1-prepare"
HTML = OUT / "QRed-Prepare.html"
TEMPLATE = FIXTURES / "QRed-Template.txt"
BUILD = FIXTURES / "build.json"
DOWNLOADS = {"saveLauncher": "QRed-Review.html", "saveRequest": "QRed-Release.txt", "saveBuild": "build.json"}


def prepare(page, state):
    page.click("#prepare")
    expect(page.locator("#status")).to_have_attribute("data-state", state)
    if state == "failed":
        expect(page.locator("#files")).to_be_hidden()
        assert page.locator("#files a[href]").count() == 0
        return
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    files = {}
    for control, name in DOWNLOADS.items():
        with page.expect_download() as item:
            page.click("#" + control)
        assert item.value.suggested_filename == name
        files[name] = item.value.path().read_bytes()
    return files


def main():
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    evidence = OUT / "evidence.json"
    evidence.unlink(missing_ok=True)
    subprocess.run(["node", DIR / "build.mjs"], cwd=ROOT, check=True)
    build = json.loads(BUILD.read_text())
    profile = build["application"]["profile"]
    assert profile["basis"] == "lab"
    public = dict(name="release-public.txt", mimeType="text/plain", buffer=profile["releaseKey"].encode() + b"\n")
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
        for name in ("basis", "browser", "major", "system"):
            expect(page.locator("#" + name)).to_have_value(str(profile[name]))
        assert int(page.input_value("#expires")) - int(page.input_value("#issued")) == 86400000
        page.set_input_files("#template", TEMPLATE)
        page.set_input_files("#build", BUILD)
        page.set_input_files("#key", public)
        for name in ("systemVersion", "hardware", "review", "sequence", "issued", "expires"):
            page.fill("#" + name, str(profile[name]))
        original = prepare(page, "ready")
        for name in ("QRed-Review.html", "QRed-Release.txt"):
            assert original[name] == (FIXTURES / name).read_bytes()
        assert json.loads(original["build.json"]) == build
        page.fill("#sequence", str(profile["sequence"] + 1))
        expect(page.locator("#files")).to_be_hidden()
        revised = prepare(page, "ready")
        updated = json.loads(revised["build.json"])
        assert updated["application"]["profile"] == {**profile, "sequence": profile["sequence"] + 1}
        assert updated["hashes"]["html"] == hashlib.sha256(revised["QRed-Review.html"]).hexdigest()
        assert json.loads(revised["QRed-Release.txt"].splitlines()[1])["profile"] == updated["application"]["profile"]
        assert all(revised[name] != original[name] for name in original)
        changed = bytearray(TEMPLATE.read_bytes())
        changed[0] ^= 1
        page.set_input_files("#template", dict(name=TEMPLATE.name, mimeType="text/plain", buffer=bytes(changed)))
        prepare(page, "failed")
        page.set_input_files("#template", TEMPLATE)
        page.set_input_files("#key", {**public, "name": "private.txt"})
        prepare(page, "failed")
        page.set_input_files("#key", public)
        page.fill("#review", "<script>UNTRUSTED</script>")
        prepare(page, "failed")
        page.fill("#review", profile["review"])
        page.fill("#expires", "1")
        prepare(page, "failed")
        page.click("#clear")
        assert not page.input_value("#template") and page.input_value("#basis") == "lab"
        assert page.evaluate("!localStorage.length && !sessionStorage.length")
        context.close()
        browser.close()
        assert not errors and not attempts
    evidence.write_text(json.dumps(dict(toolSHA256=hashlib.sha256(HTML.read_bytes()).hexdigest(),
                                        commit=build["commit"], matchedLauncherSHA256=build["hashes"]["html"],
                                        repeatable=True, newSequenceBound=True, observedNetworkAttempts=0,
                                        rejected=["changed template", "private filename", "markup", "expired"]),
                                   indent=2) + "\n")
    print("Offline browser release preparation passed", evidence)


if __name__ == "__main__":
    main()

"""Exercise a disposable browser authority, independent preparation, approval and installation."""

import base64
import hashlib
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ARTIFACTS = DIR.parents[3] / "test-artifacts"
OUT = ARTIFACTS / "level1-authority"
AUTH = OUT / "QRed-Authority.html"
PREPARE = ARTIFACTS / "level1-prepare/QRed-Prepare.html"
INSTALL = ARTIFACTS / "level1-offline/QRed-Install.html"
LAB = ARTIFACTS / "level1-managed-test"
EXAMPLES = ARTIFACTS / "browser-level1/examples"
MONITOR = """
window.failures = 0;
window.steps = [];
document.addEventListener('securitypolicyviolation', () => failures++);
window.Worker = class extends Worker {
  constructor(...args) {
    super(...args);
    this.addEventListener('message', ({data}) => {
      if (!data?.approved) return;
      if (window.failIndicator && data.op === 'approve') data.approved.pop();
      steps.push(data.approved.join(","));
    },true);
  }
};
"""


def download(page, selector, folder, name):
    with page.expect_download() as event:
        page.locator(selector).click()
    assert event.value.suggested_filename == name
    event.value.save_as(folder / name)
    return folder / name


def select(page, name, path):
    page.set_input_files("#" + name, path)


def corrupt(path):
    data = bytearray(path.read_bytes())
    data[-1] ^= 1
    return dict(name=path.name, mimeType="application/octet-stream", buffer=bytes(data))


def authority(context):
    page = context.new_page()
    page.goto(AUTH.as_uri())
    expect(page.locator("#status")).to_have_attribute("data-state", "ready")
    return page


def deny_randomness(context):
    # Simulate a failed browser source after public startup. Neither fallback
    # randomness nor a partial key download can complete an enrollment.
    page = authority(context)
    page.evaluate("""() => {
        const make = URL.createObjectURL;
        window.injected = 0;
        URL.createObjectURL = function(blob) {
            if (blob.type === "text/javascript") {
                injected++;
                blob = new Blob(["self.crypto.getRandomValues=()=>{throw new Error('Unavailable')};",blob],
                                {type: blob.type});
            }
            return make.call(URL,blob);
        };
    }""")
    page.select_option("#mode", "enroll")
    page.click("#run")
    expect(page.locator("#status")).to_have_attribute("data-state", "stopped", timeout=35000)
    assert page.evaluate("injected > 0 && !failures")
    assert page.locator("#secret").text_content() == "" and not page.locator("#downloads a").count()
    page.close()


def enroll(context, folder):
    page = authority(context)
    page.select_option("#mode", "enroll")
    page.click("#run")
    expect(page.locator("#output")).to_be_visible(timeout=30000)
    assert page.evaluate("steps.at(-2)") == "generate,wrapping-key,seal,open"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    key = download(page, '[download="release-key.qkey"]', folder, "release-key.qkey")
    public = download(page, '[download="release-public.txt"]', folder, "release-public.txt")
    code = page.locator("#secret").text_content()
    assert len(code) == 43 and len(key.read_bytes()) == 100
    assert base64.urlsafe_b64decode(public.read_text().strip() + "=") == key.read_bytes()[8:40]
    assert base64.urlsafe_b64decode(code + "=") not in key.read_bytes()
    page.click("#reset")
    assert page.locator("#secret").text_content() == "" and not page.locator("#downloads a").count()
    assert page.evaluate("!localStorage.length && !sessionStorage.length && !failures")
    # RFC 8032 section 7.1 test 1. Never use this published seed outside a test.
    seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    expected = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")

    def public_input(data):
        return dict(name="sample.txt", mimeType="text/plain", buffer=base64.urlsafe_b64encode(data).rstrip(b"="))

    page.select_option("#mode", "protect")
    select(page, "public", public)
    select(page, "seed", public_input(seed))
    page.click("#run")
    expect(page.locator("#message")).to_contain_text("does not match")
    assert not page.locator("#downloads a").count()
    select(page, "public", public_input(expected))
    select(page, "seed", public_input(seed))
    page.click("#run")
    expect(page.locator("#output")).to_be_visible()
    assert page.evaluate("steps.at(-2)") == "derive,wrapping-key,seal,open"
    assert page.locator("#secret").text_content() != code
    assert page.locator("#seed").input_value() == ""
    page.close()
    return key, public, code


def prepare(context, folder, public):
    page = context.new_page()
    page.goto(PREPARE.as_uri())
    for name, path in dict(template=LAB / "QRed-Template.txt", build=LAB / "build.json", key=public).items():
        select(page, name, path)
    for name, value in dict(review="Fictional evaluation", hardware="test", systemVersion="test", sequence="4").items():
        page.fill("#" + name, value)
    page.click("#prepare")
    expect(page.locator("#status")).to_have_attribute("data-state", "ready")
    for element, name in [("saveLauncher", "QRed-Review.html"), ("saveRequest", "QRed-Release.txt")]:
        download(page, "#" + element, folder, name)
    page.close()


def signing_inputs(context, folder, exercise_changes=False):
    page = authority(context)
    launcher = folder / "QRed-Review.html"
    for key, path in dict(request=folder / "QRed-Release.txt", program=LAB / "QRed-PDF.qred",
                          template=LAB / "QRed-Template.txt", build=LAB / "build.json", launcher=launcher).items():
        select(page, key, path)
    if exercise_changes:
        page.fill("#previous", "4")
        page.click("#compare")
        expect(page.locator("#message")).to_contain_text("newer")
        expect(page.locator("#unlock")).to_be_hidden()
        page.fill("#previous", "3")
        select(page, "launcher", corrupt(launcher))
        page.click("#compare")
        expect(page.locator("#message")).to_contain_text("does not match")
        expect(page.locator("#unlock")).to_be_hidden()
        select(page, "launcher", launcher)
    page.fill("#previous", "3")
    page.click("#compare")
    expect(page.locator("#summary")).to_contain_text("Fictional evaluation")
    return page


def sign(context, folder, key, code):
    for fault in ("tag", "code", "indicator", None):
        page = signing_inputs(context, folder, exercise_changes=fault == "tag")
        select(page, "vault", corrupt(key) if fault == "tag" else key)
        page.fill("#unlockCode", ("A" if code[0] != "A" else "B") + code[1:] if fault == "code" else code)
        if fault == "indicator":
            page.evaluate("window.failIndicator = true")
        page.click("#run")
        if fault:
            expect(page.locator("#status")).to_have_attribute("data-state", "stopped", timeout=30000)
            assert not page.locator("#downloads a").count()
        else:
            expect(page.locator("#done")).to_have_text("Release 4 signed", timeout=30000)
            assert page.evaluate("steps.filter(x => x === 'open,derive,sign,verify').length") == 2
            for name in ("approval.sig", "distribution.sig", "QRed-Distribution.txt", "record.json"):
                path = download(page, f'[download="{name}"]', folder, name)
                assert code.encode() not in path.read_bytes() and key.read_bytes() not in path.read_bytes()
        assert page.locator("#unlockCode").input_value() == ""
        assert page.evaluate("!failures")
        page.close()


def install(context, folder):
    page = context.new_page()
    page.goto(INSTALL.as_uri())
    for name, path in dict(record=folder / "record.json", request=folder / "QRed-Release.txt",
                           launcher=folder / "QRed-Review.html", program=LAB / "QRed-PDF.qred",
                           signature=folder / "approval.sig", distribution=folder / "distribution.sig").items():
        select(page, name, path)
    page.click("#check")
    expect(page.locator("#result")).to_have_attribute("data-state", "verified", timeout=30000)
    with page.expect_download() as saved:
        page.click("#save")
    verified = folder / "verified.html"
    saved.value.save_as(verified)
    assert verified.read_bytes() == (folder / "QRed-Review.html").read_bytes()
    page.goto(verified.as_uri())
    expect(page.locator("#program")).to_be_enabled(timeout=30000)
    select(page, "program", LAB / "QRed-PDF.qred")
    select(page, "approvalSig", folder / "approval.sig")
    page.click("#open")
    expect(page.locator("#status")).to_have_attribute("data-state", "ready")
    select(page, "key", EXAMPLES / "public-key.txt")
    select(page, "file", EXAMPLES / "example.pdf")
    page.click("#check")
    expect(page.locator("#result")).to_have_attribute("data-state", "verified", timeout=135000)
    assert page.evaluate("!failures")
    page.close()


def main():
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    report = OUT / "evidence.json"
    report.unlink(missing_ok=True)
    build = json.loads((OUT / "build.json").read_text())
    base = json.loads((LAB / "build.json").read_text())
    assert build["commit"] == base["commit"] == subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=DIR, text=True).strip()
    assert build["caller"] == "main.go release.go" and base["caller"] == "main.go verifyonly.go"
    assert hashlib.sha256(AUTH.read_bytes()).hexdigest() == build["hashes"]["html"]
    errors, attempts = [], []
    with sync_playwright() as api, TemporaryDirectory() as tmp:
        browser = api.chromium.launch()
        folder = Path(tmp)

        def separate():
            context = browser.new_context(offline=True, viewport={"width": 375, "height": 820})
            context.add_init_script(MONITOR)
            context.on("weberror", lambda error: errors.append(type(error.error).__name__))
            context.on("request", lambda r: attempts.append(r.method) if not r.url.startswith(("blob:", "file:")) else None)
            return context

        signer, builder, device = separate(), separate(), separate()
        deny_randomness(signer)
        key, public, code = enroll(signer, folder)
        prepare(builder, folder, public)
        sign(signer, folder, key, code)
        install(device, folder)
        browser.close()
        assert not errors and not attempts
        report.write_text(json.dumps(dict(build=build, browser=browser.version, observedNetworkAttempts=0,
            disposableAuthority=True, privateKeyExportedInClear=False, encryptedBackupReopened=True,
            importedTestVector=True, separateProfiles=True, launcherMatched=True, pdfVerified=True,
            rejected=["unavailable randomness", "mismatched key pair", "old sequence", "altered launcher", "damaged key file",
                      "incorrect unlock code", "missing service indicator"]), indent=2) + "\n")
    print(f"Browser release cycle passed. Evidence in {report}")


if __name__ == "__main__":
    main()

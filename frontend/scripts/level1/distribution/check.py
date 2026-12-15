"""Exercise the independent checker against the managed browser test release."""

import hashlib
import json
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

DIR = Path(__file__).resolve().parent
ROOT = DIR.parents[3]
OUT = ROOT / "test-artifacts/level1-offline"
LAB = ROOT / "test-artifacts/level1-managed-test"
INSTALL = OUT / "QRed-Install.html"
REPORT = OUT / "install-evidence.json"
FILES = dict(record="record.json", launcher="QRed-Review.html", request="QRed-Release.txt",
             program="QRed-PDF.qred", signature="lab.sig", distribution="distribution.sig")
OBSERVER = (DIR.parent / "observer.js").read_text() + """
window.violations = 0;
document.addEventListener("securitypolicyviolation", () => window.violations++);
SubtleCrypto.prototype.verify = () => { throw new Error("Unexpected verification provider"); };
window.ops = [];
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function(data, ...args) {
    ops.push(data.request?.op);
    return post.call(this, data, ...args);
};
"""


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def select(page, name, data=None):
    path = LAB / FILES[name]
    source = path if data is None else {"name": path.name, "mimeType": "application/octet-stream", "buffer": data}
    page.set_input_files("#" + name, source)
    expect(page.locator("#save")).to_be_disabled()
    expect(page.locator("#result")).to_be_hidden()


def submit(page, state):
    page.click("#check")
    if state == "stopped":
        expect(page.locator("#status")).to_have_attribute("data-state", state, timeout=30000)
        expect(page.locator("#result")).to_be_hidden()
        expect(page.locator("#check")).to_be_disabled()
    else:
        expect(page.locator("#result")).to_have_attribute("data-state", state, timeout=30000)
    if state != "verified":
        expect(page.locator("#save")).to_be_disabled()


def history(page, change=None):
    return page.evaluate("""change => new Promise((resolve, reject) => {
        const db = indexedDB.open("qred-release-review", 1);
        db.onupgradeneeded = () => db.result.createObjectStore("releases");
        db.onerror = reject;
        db.onsuccess = () => {
            const tx = db.result.transaction("releases", "readwrite");
            const store = tx.objectStore("releases");
            if (change) store.put(change.value, change.key);
            const keys = store.getAllKeys(), values = store.getAll();
            tx.onabort = reject;
            tx.oncomplete = () => resolve(Object.fromEntries(keys.result.map((key, i) => [key, values.result[i]])));
            db.result.close();
        };
    })""", change)


def exercise(browser, build, request, record):
    sequence = request["profile"]["sequence"]
    authority = record["keyId"]
    statement = "distribution/" + authority
    rejected, denied, errors, downloads = [], [], [], []

    def start():
        context = browser.new_context(offline=True, viewport={"width": 360, "height": 800})
        context.route("**/*", lambda route: route.continue_() if route.request.url == INSTALL.as_uri()
                      or route.request.url.startswith("blob:") else route.abort())
        context.on("request", lambda req: denied.append(req.method) if req.url != INSTALL.as_uri()
                   and not req.url.startswith("blob:") else None)
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(type(error).__name__))
        page.on("download", lambda d: downloads.append(d.suggested_filename))
        page.add_init_script(OBSERVER)
        page.goto(INSTALL.as_uri())
        expect(page.locator("#status")).to_have_attribute("data-state", "ready", timeout=30000)
        expect(page.locator("#check")).to_be_disabled()
        for name in FILES:
            select(page, name)
        return page

    def close(page):
        assert page.evaluate("violations === 0 && ops.every(op => ['verify', 'digest'].includes(op))")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.context.close()

    page = start()
    for field, other in [("keyId", "a" * 64), ("minimum", sequence + 1), ("statementHash", "b" * 64)]:
        # A rebuilt profile has no prior release. The external record must
        # still reject a different approval with the same release number.
        select(page, "record", json.dumps({**record, field: other}).encode())
        submit(page, "failed")
        rejected.append(field)
    select(page, "record", b'{"minimum":1,' + json.dumps(record).encode()[1:])
    submit(page, "failed")
    rejected.append("duplicate record field")
    select(page, "record")
    for name in ("launcher", "request", "program", "signature", "distribution"):
        data = bytearray((LAB / FILES[name]).read_bytes())
        data[-1] ^= 1
        select(page, name, bytes(data))
        submit(page, "failed")
        rejected.append("changed " + name)
        select(page, name)
    assert history(page) == {}
    before = page.evaluate("counts")
    submit(page, "verified")
    after = page.evaluate("counts")
    delta = {name: total - before[name] for name, total in after.items()}
    assert delta["verify"] == 2 and delta["digest"] == 6
    assert history(page) == {
        authority: dict(sequence=sequence, approval=sha(LAB / FILES["request"])),
        statement: dict(sequence=sequence, approval=record["statementHash"]),
    }
    expect(page.locator("#hash")).to_have_text(sha(LAB / FILES["launcher"]))
    with page.expect_download() as download:
        page.click("#save")
    assert sha(download.value.path()) == sha(LAB / FILES["launcher"])
    page.click("#clear")
    expect(page.locator("#save")).to_be_disabled()
    expect(page.locator("#result")).to_be_hidden()
    close(page)

    for label, script, expected in [
        ("wrong browser", "Object.defineProperty(navigator,'userAgent',{value:'Unsupported'});", "failed"),
        ("expired", "Date.now = () => 8640000000000000;", "failed"),
        ("unavailable storage", "IDBFactory.prototype.open = () => { throw new Error(); };", "stopped"),
        ("missing service indicator", "window.fault = 'verify-indicator';", "stopped"),
    ]:
        page = start()
        page.evaluate("() => { " + script + " }")
        submit(page, expected)
        rejected.append(label)
        close(page)

    page = start()
    # A conflict must roll back both writes, even if the launcher record
    # would otherwise be new and valid.
    conflict = dict(key=statement, value=dict(sequence=sequence, approval="c" * 64))
    history(page, conflict)
    submit(page, "stopped")
    assert history(page) == {statement: conflict["value"]}
    rejected.append("conflicting distribution")
    close(page)

    for label in ("expired after check", "superseded after check"):
        page = start()
        submit(page, "verified")
        if label.startswith("expired"):
            page.evaluate("Date.now = () => 8640000000000000")
        else:
            history(page, dict(key=authority, value=dict(sequence=sequence + 1, approval="d" * 64)))
        page.click("#save")
        expect(page.locator("#status")).to_have_attribute("data-state", "stopped")
        expect(page.locator("#save")).to_be_disabled()
        rejected.append(label)
        close(page)

    assert not denied and not errors and downloads == ["QRed-Review.html"], (denied, errors, downloads)
    return dict(commit=build["commit"], browser=browser.version, validatedDeployment=False, syntheticApproval=True,
                offline=True, observedNetworkAttempts=len(denied), operations=delta, rejected=rejected,
                checkerSHA256=sha(INSTALL), launcherSHA256=sha(LAB / FILES["launcher"]),
                statementSHA256=record["statementHash"], distributionSHA256=sha(LAB / FILES["distribution"]),
                savedLauncherIdentical=True)


def main():
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    REPORT.unlink(missing_ok=True)
    build = json.loads((LAB / "build.json").read_text())
    installer = json.loads((OUT / "build.json").read_text())
    request = json.loads((LAB / FILES["request"]).read_text().splitlines()[1])
    record = json.loads((LAB / FILES["record"]).read_text())
    assert request["profile"]["basis"] == "lab"
    assert request["commit"] == build["commit"] == subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    assert build["commit"] == installer["commit"]
    assert build["hashes"]["wasm"] == installer["hashes"]["wasm"] == request["wasm"]
    assert sha(INSTALL) == installer["installer"]["html"]
    assert sha(LAB / FILES["launcher"]) == build["hashes"]["html"]
    with sync_playwright() as api:
        browser = api.chromium.launch()
        result = exercise(browser, build, request, record)
        browser.close()
    REPORT.write_text(json.dumps(result, indent=2) + "\n")
    print(f"Independent checker passed. Evidence in {REPORT}")


if __name__ == "__main__":
    main()

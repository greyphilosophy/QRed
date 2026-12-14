"""Exercise QRed records in an offline browser. Use disposable test data only."""

import hashlib
import json
import os
import platform
import subprocess
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[3]
TARGET = sys.argv[1] if len(sys.argv) == 2 else "arm64"
if TARGET not in ("arm64", "x64") or len(sys.argv) > 2:
    raise ValueError("Expected arm64 or x64")
OUT = ROOT / "test-artifacts" / ("browser-entropy-x64" if TARGET == "x64" else "browser-entropy")
SITE = OUT / "site"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate(build):
    assert build["target"] == TARGET
    expected = {**build["runtime"], "index.html": build["hashes"]["index"], "guest.tar": build["hashes"]["guest"],
                "exercise.js": build["hashes"]["exercise"], "issuers.jws": build["hashes"]["registry"]}
    for name, value in expected.items():
        assert digest(SITE / name) == value, name
    assert build["commit"] == subprocess.check_output(
        ["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip()
    assert digest(ROOT / "frontend/package-lock.json") == build["hashes"]["lock"]


def run(browser, url, provider, deny):
    context = browser.new_context(service_workers="block")
    offline = False
    attempts = []

    def route(request):
        if not offline and request.request.url.startswith(url):
            return request.continue_()
        attempts.append("http")
        request.abort()

    context.route("**/*", route)
    context.route_web_socket("**/*", lambda socket: attempts.append("websocket"))
    try:
        page = context.new_page()
        page.goto(url, wait_until="load")
        page.evaluate("""async () => {
          window.sdk = await import("/web.mjs");
          window.kernel = new Uint8Array(await (await fetch("/unkernel.wasm")).arrayBuffer());
          window.guest = new Uint8Array(await (await fetch("/guest.tar")).arrayBuffer());
          window.registry = (await (await fetch("/issuers.jws")).text()).trim();
        }""")
        offline = True
        context.set_offline(True)
        # Observe the page realm only. OS, worker and native browser calls
        # remain outside this observation. Never log the random bytes.
        result = page.evaluate("""async ({provider, deny}) => {
          const sizes = [];
          const get = crypto.getRandomValues.bind(crypto);
          Object.defineProperty(crypto, "getRandomValues", {value(bytes) {
            sizes.push(bytes.byteLength);
            if (deny) throw new Error("Unavailable");
            return get(bytes);
          }});
          if (navigator.onLine) throw new Error("Expected offline");
          if (deny) {
            let vm, failed = false;
            try {
              vm = await sdk.createKernel({kernel, aslr: true, memoryMiB: 160});
              failed = (await vm.exec("uname", ["-srm"])).exitCode !== 0;
            } catch { failed = true; }
            finally { vm?.stop(); }
            return {sizes, failed};
          }
          const report = await QRedExperiment.run(sdk.createKernel, kernel, guest, registry, provider);
          return {sizes, ...report};
        }""", {"deny": deny, "provider": provider})
        assert not attempts
        return result
    finally:
        context.close()


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions")
    report = OUT / "evidence.json"
    report.unlink(missing_ok=True)
    build = json.loads((OUT / "build.json").read_text())
    validate(build)
    handler = partial(SimpleHTTPRequestHandler, directory=str(SITE))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        binary = os.environ.get("QRED_TEST_CHROMIUM")
        browser = pw.chromium.launch(executable_path=binary)
        try:
            blocked = run(browser, url, build["hashes"]["provider"], True)
            assert blocked["sizes"] == [32] and blocked["failed"]
            result = run(browser, url, build["hashes"]["provider"], False)
            assert result["sizes"] == [32] and len(result["rows"]) == 2
            evidence = {"validatedDeployment": False, "sourceQualified": False, "offline": True,
                        "browser": browser.version, "browserSha256": digest(Path(binary)) if binary else None,
                        "build": digest(OUT / "build.json"),
                        "os": platform.system(), "architecture": platform.machine(),
                        "networkAttempts": 0, "blockedRuntime": blocked, **result}
            validate(build)
            report.write_text(json.dumps(evidence, indent=2) + "\n")
            print("Offline entropy checks passed", browser.version)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()

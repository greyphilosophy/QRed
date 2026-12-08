# Local Chromium worker and review smoke

This entry is a separate validation bundle. It does not change the application's
production inputs or enable ink discovery in the default build. It imports the
actual worker clients, workers, signature verifier, comparison code, and review
component. Worker observation records inputs, ownership transfers, and
termination; it does not replace worker behavior.

## Initial local execution status

**The browser gate is environment-blocked, before application execution.** The
managed Chromium launcher points to a missing executable, and the official
Playwright browser download returned HTTP 403. A documented cloud-browser
attempt could not reach the local preview; inspecting its error tab was then
blocked by browser URL policy. No alternate browser-control or network
workaround was attempted.

The separate smoke bundle built successfully. The checks described below were
reproducible intended checks, not browser-worker, offline, mobile-viewport, or
physical-phone results from that execution. Its finalized `report.json` has
`status: "blocked"`, `complete: false`, the build/source fingerprints, and the
attempt history. `launch-unavailable.json`, `environment-check.json`, and
`smoke-build.json` retain the launch and build evidence. No screenshots were
produced. Unit/integration tests, fresh OCR experiments, and normal build/lint
results are reported separately. This historical local limitation is distinct
from the later GitHub CI job described next; use that job's artifact and status
to determine whether its browser execution passed.

## Self-contained CI gate

The `Verification workers, offline and mobile UI` job in `.github/workflows/ci.yml`
installs Playwright 1.62.1 and its Chromium headless shell in the runner's temporary
test environment. It builds the normal application with ink discovery disabled,
builds this separate opt-in validation entry, starts both localhost previews,
and runs the driver without skipping dense QR recovery. A failure fails the job.
The `verification-browser-smoke` artifact contains `report.json`, source/build
hashes, preview logs and synthetic screenshots, including failures.

All inputs needed by this gate are committed in
`tests/fixtures/verification-browser/`. The two original fictional PNGs and the
saved independent OCR record are byte-for-byte copies from the frozen experiment.
Small manifests retain only the IDs, dimensions, hashes, public keys and seals
needed here. `provenance.json` identifies the source manifests and verifies every
packaged input's bytes before any browser work. No separate archive or font is
required. This smoke still performs no new OCR.

## Reproduction

From `frontend/`, build and serve the separate entry:

```sh
node scripts/verificationImprovements/buildBrowserSmoke.mjs
npx vite preview --outDir build-smoke --host 127.0.0.1 --port 4175 --strictPort
```

In another terminal, run the browser driver:

```sh
node scripts/verificationImprovements/browserSmoke.mjs \
  --url http://127.0.0.1:4175 \
  --app-url http://127.0.0.1:4176 \
  --output-dir /absolute/path/to/improvements-validation/browser
```

The driver starts Chromium, but does not start a server. Only localhost HTTP
previews are accepted, and external browser requests are blocked and reported.
It defaults to Playwright's installed Chromium headless shell/browser. Playwright
is loaded from the active runtime when `CODEX_PRIMARY_RUNTIME_NODE_MODULES` is
available, otherwise from a normal local `playwright` installation. `--chromium`
and `--playwright` accept explicit local paths. CI supplies its pinned Playwright
path and uses that package's installed browser, without depending on a system
Chromium launcher.
The optional `--app-url` is a separately served normal production build. It
checks the actual mobile home page with Camera and File (no issuer-key shortcut),
enters the document check through the native File picker, and exercises optional
issuer-key disclosure and local key import before any capture, at both
390 × 844 and 320 × 568. Omit it when that preview is unavailable; CI always supplies it.

The default fixture root is the committed `tests/fixtures/verification-browser`.
`--fixtures /absolute/path/to/gray-experiments` also accepts the original complete
experiment. Required inputs are `corpus/manifest.json`, its original
`core--letter--standard--w010--a013--clean` PNG, and the corresponding
`ocr/raw/*__primary-fix-pipeline.json` independently recognized reading. The
default QR check additionally uses `density-corpus/manifest.json` and
`density--letter--visual--w010--a000--print-jpeg`. Use `--skip-qr true` to omit that
check. The driver validates PNG and browser-decoded pixel hashes against the
manifest, and rejects a smoke bundle whose source files have changed since it
was built.

For an input/build-only check on a computer without a browser, run:

```sh
node scripts/verificationImprovements/browserSmoke.mjs \
  --url http://127.0.0.1:4175 --preflight-only true
```

This validates fixture and built-source hashes, prints `browserExecuted: false`,
and exits before importing Playwright. It does not count as a browser pass.

## What is exercised

- Real original-resolution ink workers with only observed bounding boxes and
  confidence as non-pixel input; no recognized or signed words enter discovery.
- Pixel and elapsed-time budgets, cancellation while awaiting a tile and after
  tile transfer with work pending, late owned-tile erasure, retained-pixel
  immutability, and worker termination.
- The compiled reader's default opt-in gate, without supplying `inspectInk`:
  a lightweight fake primary engine and preparation bridge return one saved
  observed word, and an injected discovery spy returns the actual earlier
  worker result. This separate gate check is explicitly not OCR.
- Real signature authentication of the original fictional seal, followed by
  comparison using the saved independent OCR reading and actual discovery result.
- The actual `PhotoTextVerification` inspection controls at a 390 × 844 touch
  viewport: all three decisions, clearing a decision, full-page and close-up
  views, highlight visibility, zoom, summary, and returning to review.
- A real dense QR scan with the issuer public key and original pixels. Expected
  payload bytes are used only for scoring after the decoder returns.
- Registration and control by the shipped service worker, warm-up of both
  content-hashed worker assets, then actual worker rechecks and cancellation
  with Playwright's network set offline.
- No document horizontal overflow, browser console errors, page errors,
  external requests, unexpected OCR-model fetches, or remaining workers/scroll
  locks after cleanup.

`report.json` contains timings, source and fixture hashes, inspection output,
worker diagnostics, and pass/fail details. PNG screenshots are internal review
evidence. A browser-run failure preserves its partial report and a failure
screenshot. Input/build preflight failures stop before the report is created.

## Scope

This is a browser-worker and review-UI smoke, **not new browser OCR**. The provided
checks snapshot avoids rerunning Tesseract; previously recognized words enter
only the later authenticated comparison and UI. The document-check key import
before the first scan, and the document-first path that authenticates only after
key import, are covered separately by the SPA and standalone integration tests.

Mobile emulation uses a desktop CPU. It does not establish physical-phone
latency, iOS/WebKit behavior, camera capture quality, memory-pressure survival,
battery consumption, thermal behavior, or operating-system airplane-mode
behavior. Those remain manual-device checks before enabling the gated detector.

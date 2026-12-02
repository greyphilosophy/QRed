# Local Chromium worker and review smoke

This entry is a separate validation bundle. It does not change the application's
production inputs or enable ink discovery in the default build. It imports the
actual worker clients, workers, signature verifier, comparison code, and review
component. Worker observation records inputs, ownership transfers, and
termination; it does not replace worker behavior.

## Recorded execution status

**The browser gate is environment-blocked, before application execution.** The
managed Chromium launcher points to a missing executable, and the official
Playwright browser download returned HTTP 403. A documented cloud-browser
attempt could not reach the local preview; inspecting its error tab was then
blocked by browser URL policy. No alternate browser-control or network
workaround was attempted.

The separate smoke bundle built successfully. The checks described below are
reproducible intended checks, not browser-worker, offline, mobile-viewport, or
physical-phone results from this execution. The finalized `report.json` has
`status: "blocked"`, `complete: false`, the build/source fingerprints, and the
attempt history. `launch-unavailable.json`, `environment-check.json`, and
`smoke-build.json` retain the launch and build evidence. No screenshots were
produced. Unit/integration tests, fresh OCR experiments, and normal build/lint
results are reported separately.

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
  --fixtures /absolute/path/to/gray-experiments \
  --output-dir /absolute/path/to/improvements-validation/browser
```

The driver starts Chromium, but does not start a server. Only localhost HTTP
previews are accepted, and external browser requests are blocked and reported.
It defaults to `/usr/bin/chromium` and the installed primary-runtime Playwright
module; `--chromium` and `--playwright` accept explicit local paths.
The optional `--app-url` is a separately served normal production build. It
checks the actual mobile home page, optional issuer-key disclosure, and local
public-key import before any capture. Omit it when that preview is unavailable.

Required inputs are the frozen experiment's `corpus/manifest.json`, its original
`core--letter--standard--w010--a013--clean` PNG, and the corresponding
`ocr/raw/*__primary-fix-pipeline.json` independently recognized reading. The
default QR check additionally uses `density-corpus/manifest.json` and
`density--letter--visual--w010--a000--print-jpeg`. Use `--skip-qr true` to omit that
check. The driver validates PNG and browser-decoded pixel hashes against the
manifest, and rejects a smoke bundle whose source files have changed since it
was built.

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
only the later authenticated comparison and UI. The home-to-key-import-to-first-
scan path is covered separately by the SPA and standalone integration tests.

Mobile emulation uses a desktop CPU. It does not establish physical-phone
latency, iOS/WebKit behavior, camera capture quality, memory-pressure survival,
battery consumption, thermal behavior, or operating-system airplane-mode
behavior. Those remain manual-device checks before enabling the gated detector.

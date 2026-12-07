# Production third-party notices

The default frontend build (both Workers and Pages build commands) now emits
`THIRD-PARTY-NOTICES.txt` into the static build directory. The reviewed manifest
in `frontend/scripts/reviewedDistributionNotices.json` pins the 19 package locations
observed in the validated main browser and Pages Worker bundle reports, with
exact versions, root notice filenames and SHA-256 values. Source: [npm notice
evidence](https://github.com/greyphilosophy/QRed/actions/runs/47684709730/artifacts/16001399210)
and [schema 2 bundle evidence](https://github.com/greyphilosophy/QRed/actions/runs/47716973896/artifacts/16016126525).
The build copies the full installed upstream notice bytes, retaining copyright
and license text; it does not infer obligations from SPDX identifiers. Review
any changed package version, notice file list or bytes before updating the
manifest. CI compares the actual output with the expected bytes and checks
that every package identified by the two validated bundle reports is covered.
No QRed license terms are changed.

This is an incremental publication, not a complete compliance inventory.
Existing component notices under `ocr/v1/` and `pdfjs/<version>/` remain intact.
The copied Tesseract worker and core/model data, PDF.js separate workers and
fonts/CMaps/WASM, actual Wrangler Workers bundle, vendor/injected code and
additional subdirectory notices require separate examination. The three
missing-root-notice flags (@napi-rs/canvas-linux-x64-gnu, @tesseract.js-data/eng,
tr46 nested under node-fetch) remain open until exact upstream provenance and
distribution are established; absence from the two bundle reports does not
prove absence from all shipped files. Track remaining work in
[issue #312](https://github.com/greyphilosophy/QRed/issues/312).

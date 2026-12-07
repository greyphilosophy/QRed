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
that every package identified by the validated bundle reports is covered.
No QRed license terms are changed.

This is an incremental publication, not a complete compliance inventory.
Existing component notices under `ocr/v1/` and `pdfjs/<version>/` remain intact.
The copied Tesseract worker and core/model data, PDF.js separate workers and
fonts/CMaps/WASM, vendor/injected code and additional subdirectory notices
require separate examination. The root-config Wrangler bundle is now covered
for identified frontend packages as described below. The three
missing-root-notice flags (@napi-rs/canvas-linux-x64-gnu, @tesseract.js-data/eng,
tr46 nested under node-fetch) remain open until exact upstream provenance and
distribution are established; absence from the covered bundle reports does not
prove absence from all shipped files. Track remaining work in
[issue #312](https://github.com/greyphilosophy/QRed/issues/312).

## Copied component retention guard

`reviewedComponentNotices.json` pins the 14 upstream notice files already
copied from PDF.js 6.5.438, Tesseract.js 6.0.1 and Tesseract.js-core 6.1.2,
plus the generated OCR notice. The baseline is the
[exact-head production inventory for #318](https://github.com/greyphilosophy/QRed/actions/runs/47729438791/artifacts/16020757840).
Both normal builds and the CI output check now require the exact installed
and locked versions, match the upstream file hashes, and compare the actual
production copies byte for byte. The English model package metadata and
compressed model are also matched against their exact copied source and
baseline hashes. Missing, stale or changed source/output bytes fail the build.
Do not update these pins merely to make a dependency upgrade pass: review
the source notice text, any newly required notices, and distribution scope.

This guard preserves existing attribution rather than asserting that it is
legally exhaustive. In particular, the English model's package identity and
byte match do not resolve its upstream model licensing provenance, and the
generated OCR attribution is not a substitute for required upstream text.
Injected/unclassified inputs, embedded/vendored notices and the three
original review flags remain open
under #312.

## English model upstream provenance

The compressed model installed by `@tesseract.js-data/eng@1.0.0` matches the exact [Naptha model blob](https://github.com/naptha/tessdata/blob/b86746569320a6103cea84cc2b8d9ee74f0f45d3/4.0.0_best_int/eng.traineddata.gz) byte for byte by SHA-256 (`45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91`, 2,952,873 bytes). The pinned [integerization script](https://github.com/naptha/tessdata/blob/b86746569320a6103cea84cc2b8d9ee74f0f45d3/gzip-integerize-traineddata.sh) and its [tessdata_best submodule](https://github.com/tesseract-ocr/tessdata_best/tree/e9f15884bc503cf905c8a1dbbc9cb14458152628) establish provenance. Production now copies the verbatim [source model LICENSE](https://github.com/tesseract-ocr/tessdata_best/blob/e9f15884bc503cf905c8a1dbbc9cb14458152628/LICENSE) and [Naptha LICENSE](https://github.com/naptha/tessdata/blob/9c2fee3df42e6cdc19ebc1e4fb05a5bafa48dab0/LICENSE), plus a separate provenance notice. The latter LICENSE was added after the model commit. The exact copied bytes are pinned and verified in both production build paths and CI. Existing notices remain intact.

The package manifest declares MIT (and is retained verbatim), but the package does not provide a separate root MIT notice. Preserve the Apache-2.0 model licenses; do not manufacture a copyright notice or treat the MIT metadata as overriding upstream terms. The separate wrapper attribution question remains open, as do the other missing-root-notice flags and remaining Workers/embedded-code coverage in #312.

## Separate Vite worker bundles

The production CI build opts into Vite's separate `worker.plugins` pipeline
([Vite worker options](https://vite.dev/config/worker-options.html)). It records
and validates distinct schema 2 reports for the photo scan and ink discovery
workers alongside the browser and Pages Worker reports. Missing, mislabeled,
unknown-entry or stale reports fail validation; every observed package must
have an exact matching reviewed notice. All chunk module inputs from each
worker are counted, including any shared chunks. The reports contain only
lockfile-relative package identities, counts and build/lock identities, not
raw module paths or source. Default non-evidence builds keep the same worker
configuration. This does not inspect opaque copied PDF.js/Tesseract bundles,
or embedded/vendored code. Root-config Wrangler compilation is covered
separately below; remaining coverage gaps are tracked in #312.

## Actual Wrangler dry-run bundle

CI compiles the checked-in repository-root Workers configuration using the
isolated Wrangler 4.171.0 CLI ([release](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.171.0))
with `deploy --dry-run --outdir ... --metafile ...` ([command documentation](https://developers.cloudflare.com/workers/wrangler/commands/workers/)).
It does not upload or deploy anything. CI saves the Pages build, runs the
separate repository-root `npm run build:worker` command, requires no Pages
`_worker.js` in Workers assets, and compares all other assets byte for byte
before the dry-run. Both outputs are checked for the reviewed notices. The
first dry-run demonstrated that Wrangler correctly rejects the Pages bundle
as a Workers static asset; this guard is not suppressed. The exact tool version is checked;
its transitive test-tool installation is isolated from application lockfiles.
CI requires a fifth exact-revision/lock report derived from the emitted JS
bundle inputs, checks the QRed Worker entry and existing output files, and
requires reviewed notices for all identified frontend package locations.
It also dry-runs the checked-in `frontend/wrangler.jsonc` from the frontend
project root with the same CLI, including its configured custom build command.
A distinct sixth report is mandatory and cannot substitute for the root-config
report. The alternate build must retain the same static asset bytes and exclude
`_worker.js`; both reports must pass notice coverage checks.
Raw metadata, bundle files and source maps stay in the runner's temporary
directory; only the existing sanitized package/count report is retained.
This checks an actual local Wrangler compilation, not the Pages esbuild
substitute. It does not establish the dashboard's Wrangler version or active
production configuration, the provenance of tool-injected/unclassified inputs,
or licensing of opaque copied bundles.
Those obligations, the three missing-root-notice flags, and final deployed
notice verification remain open under #312. Do not interpret an empty package
list or unclassified count as proof of absence of third-party code.

## Complete copied asset identity guard

The [exact-head #323 production inventory](https://github.com/greyphilosophy/QRed/actions/runs/47782448421/artifacts/16043471794)
(13 OCR files and 202 PDF.js files) supplies the baseline for the complete
`ocr/` and `pdfjs/` static asset trees. Both production build commands and CI
now check a deterministic SHA-256 of sorted relative file paths, byte lengths
and per-file SHA-256 values (path, NUL, decimal length, NUL, hash, LF). Missing,
modified or additional files, including stale versioned assets, fail the build;
nonregular entries are rejected. The OCR worker and all four core runtime
variants also require exact source/output byte equality using the locked
upstream package version and reviewed output hashes. The existing upstream
notice checks remain mandatory. This pins the actual bytes being reviewed and
prevents unnoticed changes to copied code while its embedded attribution is
being investigated. It does not establish embedded dependency licensing or
resolve the three missing-root-notice flags. Review exact upstream source and
notice obligations before changing the baseline; do not simply refresh hashes
for a changed build.

## Live notice delivery verification

The existing deployed-site smoke workflow now passes `--check-notices`.
It retrieves the consolidated notice and all reviewed component notice files,
including English model package metadata, over the same HTTPS origin, requires
HTTP 200 and the original path, and compares raw response bytes by SHA-256.
A missing notice, stale text, HTML fallback, or different redirect destination
fails the probe. The consolidated hash is pinned from [#324's validated output](https://github.com/greyphilosophy/QRed/actions/runs/47792050079/artifacts/16047352472)
and checked against both actual build outputs as well as the live response.
Component hashes are shared with the existing build manifest. No binary models
or other runtime assets are downloaded by this probe. Review the consolidated
hash whenever reviewed upstream notice contents change. For an exact release
check, run the smoke workflow with the expected deployed commit SHA; a checkout
whose reviewed notices differ from the deployed release may fail until the
matching release is deployed. The notice probe brackets the notice requests with uncached build metadata checks;
a revision change or an unverified initial revision makes the result inconclusive.
A two-minute overall request budget preserves diagnostics during partial outages,
without allowing any skipped request to count as successful. Successful mocked tests are not evidence that
production is already serving these bytes, and a successful live check does
not resolve unreviewed upstream attribution obligations.

## Tesseract browser worker companion notice

The exact published [Tesseract.js 6.0.1 distribution](https://app.unpkg.com/tesseract.js@6.0.1/files/dist/) includes a 466-byte [worker.min.js.LICENSE.txt](https://app.unpkg.com/tesseract.js@6.0.1/files/dist/worker.min.js.LICENSE.txt), containing extracted attribution for buffer, ieee754, regenerator-runtime and zlib.js. The existing copied worker did not preserve this companion file. This increment copies the verbatim installed companion at its adjacent original filename and checks the exact locked package integrity, version and pinned source/output bytes. The [exact-head draft production inventory](https://github.com/greyphilosophy/QRed/actions/runs/47822075253/artifacts/16059259925) records the 466-byte sidecar with SHA-256 `45f54171aeaa1d10c0c1a66f374b7bba1f02472b1487fbe892eec04f840002ac`; independent comparison with the prior main inventory found all 215 prior component rows unchanged. The full 14-file OCR tree is now pinned with no additional-file exemption, and the sidecar is included in the 21 live notice expectations. A matching but altered installed and copied file fails the source hash check. This is evidence from the actual locked CI installation, not an independent raw CDN download. This extracted comment file does not by itself establish complete MIT/BSD text or attribution for all embedded code. The remaining worker dependency and tr46 provenance questions are still open.

## Full notices for named embedded Tesseract worker components

The worker companion extracted by Webpack names buffer, ieee754,
regenerator-runtime and zlib.js. The pinned [Tesseract.js 6.0.1 upstream
lock](https://github.com/naptha/tesseract.js/blob/9d9b666ad5d253451857f4085763e2a9586e984f/package-lock.json)
and [Webpack build configuration](https://github.com/naptha/tesseract.js/blob/9d9b666ad5d253451857f4085763e2a9586e984f/scripts/webpack.config.prod.js)
identify the source release and buffer injection. The lock specifies buffer
6.0.3, ieee754 1.2.1, zlibjs 0.3.1 and regenerator-runtime 0.13.11.
The full regenerator-runtime license is already in the consolidated notice
at the same version. The new public `OCR-WORKER-THIRD-PARTY-NOTICES.txt`
preserves the other three full upstream LICENSE files verbatim, with their
immutable source commit links and versions; the original worker sidecar and
all existing licenses remain. The upstream package manifests at those commits
confirm the versions. Production and live smoke checks reuse the reviewed
generated-notice hash mechanism; negative controls reject missing and
same-length modified output. The file is at the site root to avoid changing
the pinned OCR executable/model tree and its immutable cache namespace.
This is a conservative attribution increment based on the published sidecar
and upstream release lock, not a reproducible proof of the exact module
versions bundled into the npm worker. Inspect the installed published source
map and compare original module contents to exact upstream sources, including
base64-js, other embedded dependencies and tr46; do not close #312 on this
increment alone. The three original flags and live delivery remain open.

## Additional source-map-confirmed base64-js notice

The [actual installed worker module report](https://github.com/greyphilosophy/QRed/actions/runs/47879972819/artifacts/16084599909) identifies `base64-js/index.js` with SHA-256 `829eadd8a1a441d25be0cb93b00e16a0d0c20fd294db95d8f2ed87e6954b7182`. The original [upstream v1.5.1 source](https://github.com/beatgammit/base64-js/blob/f3ea7adb089960fefdba11bf3ec4bd3c907ecf8a/index.js) matches that digest byte for byte, and the Tesseract.js 6.0.1 source lock corroborates the version. The [upstream LICENSE](https://github.com/beatgammit/base64-js/blob/f3ea7adb089960fefdba11bf3ec4bd3c907ecf8a/LICENSE) has SHA-256 `5b37224c080cdcc97c871ada971c224e9926370fe74f11b539aa1cf9f3b1aca1`; its full text is appended to the existing OCR worker notice without removing earlier attribution. The existing production hash, live expectation and missing/stale output tests are updated together. This is a conservative inclusion, not a unique-version proof or an exclusion of other modules: the installed map has not been independently pinned to the npm release and unclassified inputs remain. Issue #312 stays open.

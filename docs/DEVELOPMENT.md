# Reproducible local development checks

QRed's frontend is in `frontend/` and browser tests are in `tests/`. Run the following from the repository root on Linux/macOS (or an equivalent Make shell).

## Install once

- Node.js and Python versions pinned in `.node-version` and `.python-version`, npm, Make and Poppler (`pdftoppm` and `pdftotext`).
- Run `npm ci --prefix frontend`.
- Create and activate a Python virtual environment, then run `python -m pip install -r requirements.txt` and `python -m playwright install chromium`.
- Run `make doctor` to check dependencies. Override the Python interpreter with `QRED_PYTHON` if needed; doctor never installs anything.

## Commands

| Command | Actual coverage |
| --- | --- |
| `make check-docs` | Validate the documentation inventory, maintained local link paths, stable requirement IDs, referenced inventoried tests and named Make targets. No browser or frontend dependencies required. |
| `make test-inventory` | Validate the [central test inventory and classifications](TEST_INVENTORY.md) without installing frontend or browser dependencies. |
| `make check-fast` | Frontend ESLint, all inventoried repository Node guards, and the same fast Vitest selection as CI. |
| `make check-full` | ESLint, browser inventory and exactly-once collection coverage, all inventoried Node/Python guards and Vitest suites (isolated OCR), a fresh build, and all browser pytest files. CI additionally exercises dedicated standalone gates. |
| `make test-ocr` | Real sealing-to-OCR Vitest acceptance (single worker), browser sealing/OCR and receipt acceptance. |
| `make test-scanner` | QR/pixel recovery unit and acceptance, plus scanner worker, workshop and workflow browser tests. |
| `make list-tests FEATURE=ocr LEVEL=acceptance` | List matching automated files without executing them; filters are optional. |
| `make test FEATURE=ocr LEVEL=acceptance` | Run matching automated files with their actual runners; build/serve the app if browser cases match. Require at least one filter. |
| `make benchmark BENCHMARK=adaptive-dispatch` | Run the optical regression in an isolated single-worker measurement session and retain JSON under `test-artifacts/benchmarks/`. Run `make benchmark` to list profiles. |
| `make reproduce CASE=<name>` | One allowlisted real regression, not a canned success. Run without a case to list choices. |

The runner tears down its preview even on failed checks. Stop another process using port 3000 before browser tests. Local full checks are a comprehensive pass, but Actions additionally isolates expensive shards and runs a browser smoke workflow; those remain required on PRs.

Named cases: `black-banner`, `curved-photo`, `pale-watermark`, `ocr-acceptance`, `exact-pdf`, `scanner-handoff`.

Never weaken a failing acceptance assertion or replace real OCR/QR inputs with mocked outcomes. See [AGENTS.md](../AGENTS.md), [scanner integration coverage](SCANNER_INTEGRATION_COVERAGE.md) and [OCR acceptance](SEALING_OCR_ACCEPTANCE.md). Test outputs under `test-artifacts/` are gitignored, but inspect any artifacts before sharing.

## Reproducible toolchain and configuration hygiene

Use the exact Node and Python versions recorded in the root `.node-version`
and `.python-version` files (the versions in successful CI run
[47590962992](https://github.com/greyphilosophy/QRed/actions/runs/47590962992)).
CI and `make doctor` use those same pins. The Python requirements pin the
observed Linux dependency set, not platform-specific wheel hashes; npm uses
its checked-in lockfiles. Update the pins deliberately and verify the new
baseline in CI. Cloudflare hosting is configured separately; select the same
Node version for whichever build root is deployed.

The existing repository checks validate manifest/lockfile consistency,
patched dependency pins, shared Wrangler settings and secret-file ignore
rules. The root npm package remains a deployment shim; esbuild is now an
explicit frontend build dependency.
Wrangler entry point, asset directory, schema paths and the frontend-only
build command differ intentionally by directory; the shared values must agree.
Frontend source lint remains unchanged; infrastructure lint adds selected
correctness rules for the Worker and top-level build scripts. Node tooling
receives syntax checks. These are not a full unused-code or type analysis.

The [dependency advisory workflow](../.github/workflows/dependency-audit.yml)
runs weekly, on demand and for PRs or main pushes changing dependency/security
configuration (including `.node-version`), outside the normal PR matrix. PRs,
main pushes, scheduled runs and manual audits use the
same high/critical failure threshold; malformed or unavailable reports fail. It uses lockfile-only
npm audits without install scripts and checks the root and frontend scopes
(including a separate production-dependency view). High/critical findings
fail that workflow; they are not automatically accepted or fixed. A finding
requires examination of the actual affected dependency, reachability and
upgrade/patch implications. No audit sends documents or keys.
The [Python advisory workflow](../.github/workflows/python-dependency-audit.yml)
audits the resolved test requirements with pip-audit in an isolated environment;
it runs weekly, on demand and for relevant PRs and main pushes. Known findings
or incomplete strict audits fail the workflow. The [npm license evidence
workflow](../.github/workflows/npm-license-evidence.yml) inventories installed
frontend production dependency candidates without lifecycle scripts, preserving
license/notice files and review flags. Both use the same exact runtime pins as
CI. Review flagged packages and verify distributed build assets separately.
For the signed component inventory and local build steps, see the
[release SBOM](DEPLOYMENT.md#release-sbom). Neither report establishes license compliance.


### Dependency remediation and developer-server boundaries

Known development-server advisories include Vite
[GHSA-p4f5-76q4-ffq7](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7),
Vitest [GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp)
and esbuild [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99).
These advisories applied to the prior locked development tools; that does not
establish that a deployed QRed asset was vulnerable. Never expose Vite or Vitest servers to the LAN
or internet, including via CLI overrides, tunnels or port forwarding. Local
server defaults bind to loopback, disable optional Vitest API/browser servers
and add deny patterns for key exports and local secret files. Never put real
secrets under the repo, especially not in Vite's public directory; its static
serving rules differ. These settings mitigate exposure, not the upstream bugs.

The audit workflow records package-specific JSON reports for root, production
and full frontend scopes. See the dependency-security PR for the measured
candidate history. The first Vite 6 / Vitest 3 candidate passed 2,068 fast
tests but left three critical findings. The second candidate, resolved by
npm in [run 47611481527](https://github.com/greyphilosophy/QRed/actions/runs/47611481527),
used Vite 8.4.1, Vitest 5.1.2,
esbuild 0.28.2 and compatible transitive fixes.
It preserved the resolved production dependency graph and reported only the
separately addressed PDF.js advisory. The exact generated manifest and lockfile
are committed after verifying their SHA-256 digests against the runner.
Vitest no longer accepts minWorkers; the existing maxWorkers=1 limits and
test selectors are retained. Worker-constructor mocks use explicit queues,
preserving the original assertions. Full normal CI remains the adoption gate.

The combined upgrade includes PDF.js 6.5.438 and the resolved native canvas
1.2.1 packages from the separately validated PDF.js security change. The
combined lockfile reconciles only those package entries with the npm-generated
development-tool candidate. Full CI must install and test the combined graph;
the combined lockfile reported zero findings in all three scopes in
[dependency audit 47617039590](https://github.com/greyphilosophy/QRed/actions/runs/47617039590).
This is an npm registry advisory snapshot, not a guarantee against unknown
vulnerabilities. Existing offline copies must reconnect and update to receive
the PDF.js fix.

### Vite 8 standalone tools and previews

From `frontend/`, run Vite-transformed standalone fixture scripts with
`node scripts/runViteScript.mjs scripts/<entry>.mjs`. The supported SSR module
runner executes the original script in-process without starting a listening HTTP
server, and closes Vite when the script finishes. The retired transitive CLI is
not required. The two browser-smoke previews use separate, already-built output
directories and loopback ports; only the second preview explicitly bypasses
the Vite 8 same-project command lock. Both previews must become reachable and
the original browser assertions must run. Startup failures print their logs.

### Production asset size review

The existing frontend-build job inventories the completed `frontend/build`
output after `npm run build:pages` and retains the JSON as the
`production-asset-inventory` artifact for 14 days. Download the report from
a successful main run and the proposed change's run, keeping their commit/run
identities with the reports. Alternatively, from a fresh local production build:

```sh
npm run build:pages --prefix frontend
node tools/ci/build-asset-inventory.mjs frontend/build test-artifacts/build-assets/local.json
node tools/ci/build-asset-inventory.mjs --compare before.json after.json
```

The output file must be new and outside the build directory. Comparison
reports raw byte changes by group, added/removed paths, and changed digests
(including equal-size changes). It rejects inconsistent report accounting.
Hashed bundle names can appear as additions/removals even for an ordinary
rebuild; compare group totals, not filenames alone. The hashes in a downloaded
report are evidence recorded by that build, not independently recomputed by
the comparison command.

Measured baseline from main commit `4b283e3ba6e37fb1426ba8e03397af8b4df8562f`, December 6, 2026
([CI run 47684709574](https://github.com/greyphilosophy/QRed/actions/runs/47684709574)):

| Group | Files | Raw bytes |
| --- | ---: | ---: |
| Root | 21 | 173,770 |
| Application assets | 18 | 3,460,308 |
| OCR | 10 | 20,498,297 |
| PDF.js | 202 | 3,388,016 |
| Total | 251 | 27,520,391 |

Use this as a dated reference, not a hard cap. Investigate increases and
record intentional growth when changing dependencies or generated assets.
These are distributed bytes, not network transfer sizes, cache residency,
memory use, or a complete third-party module inventory. Do not remove OCR
core variants or PDF assets solely because they are large: establish the
browser selection/fallback behavior, offline cache requirements and acceptance
coverage first. No automatic size threshold is introduced by this comparison.

# Reproducible local development checks

QRed's frontend is in `frontend/` and browser tests are in `tests/`. Run the following from the repository root on Linux/macOS (or an equivalent Make shell).

## Install once

- Node.js **24**, Python **3.12**, npm, Make and Poppler (`pdftoppm` and `pdftotext`).
- Run `npm ci --prefix frontend`.
- Create and activate a Python virtual environment, then run `python -m pip install -r requirements.txt` and `python -m playwright install chromium`.
- Run `make doctor` to check dependencies. Override the Python interpreter with `QRED_PYTHON` if needed; doctor never installs anything.

## Commands

| Command | Actual coverage |
| --- | --- |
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
explicit frontend build dependency at its previously locked version.
Wrangler entry point, asset directory, schema paths and the frontend-only
build command differ intentionally by directory; the shared values must agree.
Frontend source lint remains unchanged; infrastructure lint adds selected
correctness rules for the Worker and top-level build scripts. Node tooling
receives syntax checks. These are not a full unused-code or type analysis.

The [dependency advisory workflow](../.github/workflows/dependency-audit.yml)
runs weekly and on demand, outside the required PR matrix. It uses lockfile-only
npm audits without install scripts and checks the root and frontend scopes
(including a separate production-dependency view). High/critical findings
fail that workflow; they are not automatically accepted or fixed. A finding
requires examination of the actual affected dependency, reachability and
upgrade/patch implications. No audit sends documents or keys. Python package
advisory scanning and a full dependency/SBOM audit are separate follow-up work.

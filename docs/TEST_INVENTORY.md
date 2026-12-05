# Test inventory

The central file-level inventory is [tests/inventory.json](../tests/inventory.json).
It records the repository's tests regardless of which CI job runs them. Keep
tests beside their existing implementations; this phase does not move tests,
change selectors, change test assertions, or alter product code.

## Read the inventory

- `schema`: version of the inventory format.
- `suites`: sorted repository-relative paths, grouped by the actual runner:
  Vitest (frontend, Worker, frontend scripts), pytest (browser tests),
  Node's built-in test runner (repository checks), and Python unittest (tooling).
  A file can contain several different levels or features and many test cases;
  this inventory does not yet claim test-level classification.
- `nonSuites`: explicit, explained exceptions for test-like filenames that are
  templates, not independently runnable test suites.
- `standaloneChecks`: known nonstandard smoke checks, diagnostics, benchmarks,
  and the physical acceptance protocol, with execution mode and purpose.
  A listed manual/physical check is not evidence that it has been executed.
  These entries are maintained explicitly; the validator checks their paths
  and metadata, not whether every possible diagnostic script is listed.

The [regression lab](REGRESSION_LAB.md) remains the source for named failure
scenarios, fixture provenance, and expected outcomes. Existing CI and local
test selection remain authoritative for execution in this phase.

## Maintain the inventory

When adding, moving, or deleting a test, update its corresponding entry in
`tests/inventory.json` in the same PR. Keep each runner group sorted. Run:

```sh
make test-inventory
# Or, without Make:
node --test tools/ci/test_inventory.test.mjs
```

No npm installation, browser, OCR model, or network access is needed for this
check; it needs Node and a Git checkout. The validator uses tracked and
nonignored untracked files, excludes removed paths, and fails on missing,
duplicated, stale, misclassified or unexplained test entries. CI runs it in
the existing frontend-build job; no runner or production behavior changes.

The convention is `*.test.*` or `*.spec.*` (JS/TS variants), with frontend
suites assigned to Vitest and other conventional JS suites to Node test;
`test_*.py` under tests uses pytest and tooling Python tests use unittest.
Outside those conventions, explicitly list standalone checks or update the
discovery contract when introducing a new test runner or naming convention.
The two legacy Node harness templates are explicitly exempted rather than
silently interpreted as suites.

Do not put private documents, photos, secrets, test transcripts or keys into
the inventory. Add only repository-relative source paths and non-sensitive
descriptions. Keep generated results in gitignored artifact locations.
Physical tests, current deployment checks, and independent original-pixel
OCR evidence retain their distinct meanings; see [AGENTS.md](../AGENTS.md).

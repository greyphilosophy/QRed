# QRed deployed-site checks

QRed's browser tests use Vite preview, which **cannot prove** Cloudflare
redirect rules, production HTTP response headers or deployed revision.

A separate [deployed-site workflow](../.github/workflows/deployed-site-smoke.yml)
runs daily and on request. It makes public HTTPS GET requests without
submitting a document. To verify a specific deployment, run these commands
from the root of a clean checkout of the commit you expect to be live.
The probe and its tests need only the repository’s pinned Node version.

```sh
node --test tools/ci/check_live_site.test.mjs
node tools/ci/check_live_site.mjs --site https://qred.org --check-notices --expected-sha "$(git rev-parse HEAD)"
```

`--check-notices` compares the SHA-256 digests of the deployed notices and
[public registry files](../frontend/scripts/registryFiles.mjs) with the
reviewed hashes and registry bytes in your checkout. It also checks the
build revision before and after those downloads. If the revision changes,
rerun after the rollout finishes. Omitting `--expected-sha` skips the
comparison with the requested commit. The file checks still use your checkout.

It rejects an HTTP downgrade **at any redirect hop**, redirect loops or
cross-origin redirects, missing route/metadata/headers, a 200 homepage for an
unknown path, outdated public diagnostic metadata, and missing or unexpected
deployed build SHA. It checks that `/app/` serves the homepage directly
and that the manifest preserves the app ID and limits launch and link
handling to `/app/`. The shared frontend build emits `build-info.json` into
the deployed assets for both Workers and Pages. It uses the public Workers,
Pages, or GitHub Actions commit SHA (or the local Git revision). The endpoint
is served with `Cache-Control: no-store`; no document contents are involved.

Both Wrangler configs now use `not_found_handling: 404-page`, with a
`frontend/public/404.html`. Cloudflare serves `security.html` at the canonical path `/security`;
`/security.html` and `/security/` should converge there without downgrading
HTTPS. Do not redirect `/security` back to `/security.html` in `_redirects`.
The explicit verifier alias in that file still uses a relative destination.
`frontend/public/_headers` configures static-response protection.
Cloudflare Pages/Bulk Redirects, account-level rules and other edge
configuration may take precedence over repository redirects. If the live
`/security` route still downgrades, **inspect and correct the Cloudflare
dashboard rule**; this repository cannot remove that rule by itself.

HSTS is not introduced while the reported HTTP downgrade remains
unconfirmed. Once all required redirects and hosts pass, start with a
short HSTS lifetime before increasing it; do not enable preload or
includeSubDomains without a broader domain audit.

## Optional public key lookup

Use a disposable test key and a public test identifier you control.
[Publish the matching key](EXTERNAL_KEYS.md#publish-a-didweb-key) for
assertions. In a fresh browser session inspect outbound requests while
checking a fictional seal. Verify that declining makes no external request.
Approve a lookup, confirm a single GET to the displayed destination
without the fragment, and check that the matching signature retains its
external source. Test each provider you plan to use from the deployed
origin. A successful visit to a resolver in a browser tab does not
establish that it permits cross-origin reads from QRed.

Scheduled test success is not proof of physical print/phone acceptance.
See [physical benchmark](PHYSICAL_PRINT_BENCHMARK.md).

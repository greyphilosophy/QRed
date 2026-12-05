# QRed deployed-site checks

QRed's browser tests use Vite preview, which **cannot prove** Cloudflare
redirect rules, production HTTP response headers or deployed revision.

A separate [deployed-site workflow](../.github/workflows/deployed-site-smoke.yml)
runs every day and on request. It checks the real HTTPS site with public,
non-sensitive GET requests. To run from a network-connected machine:

```sh
node --test tools/ci/check_live_site.test.mjs
node tools/ci/check_live_site.mjs --site https://qred.org
node tools/ci/check_live_site.mjs --site https://qred.org --expected-sha <full-commit-sha>
```

It rejects an HTTP downgrade **at any redirect hop**, redirect loops or
cross-origin redirects, missing route/metadata/headers, a 200 homepage for an
unknown path, outdated public diagnostic metadata, and missing or unexpected
deployed build SHA. The build pipeline publishes `build-info.json` using the
public commit SHA; no document contents are involved.

Both Wrangler configs now use `not_found_handling: 404-page`, with a
`frontend/public/404.html`. Canonical security/verifier aliases are
documented in `frontend/public/_redirects`; their destinations are
**relative**, so HTTPS cannot be replaced with HTTP by this code.
`frontend/public/_headers` configures static-response protection.
Cloudflare Pages/Bulk Redirects, account-level rules and other edge
configuration may take precedence over repository redirects. If the live
`/security` route still downgrades, **inspect and correct the Cloudflare
dashboard rule**; this repository cannot remove that rule by itself.

HSTS is not introduced while the reported HTTP downgrade remains
unconfirmed. Once all required redirects and hosts pass, start with a
short HSTS lifetime before increasing it; do not enable preload or
includeSubDomains without a broader domain audit.

Scheduled test success is not proof of physical print/phone acceptance.
See [physical benchmark](PHYSICAL_PRINT_BENCHMARK.md).

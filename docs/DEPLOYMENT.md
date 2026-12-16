# Deploy QRed to Cloudflare

```bash
cd frontend
npm run build:pages
```

The build outputs static assets to `frontend/build/` and bundles the Worker into `frontend/build/_worker.js`. This is the Pages-compatible build; it does not deploy anything. See the Workers and Pages options below.


## Verify an offline release

The [CI workflow](../.github/workflows/ci.yml) builds the static verifier and
[offline registry index](TRUSTED_ISSUERS.md#offline-registry-index) from the
same checkout. On successful pushes to the original repository’s `main`,
a separate GitHub-hosted job signs four files using
[GitHub artifact attestations](https://github.com/actions/attest).
That job runs no repository code and holds no long-lived QRed secret.
It checks the software bill of materials (SBOM) against the commit and archive
digest, verifies each signature subject and rejects altered copies of the index
and SBOM before publishing the **signed-offline-release** Actions artifact.
Pull requests and manual CI runs provide **unsigned-sbom** for review.
The intermediate artifact and local builds have no release signature.

| File | Purpose |
| --- | --- |
| `qred-registry.json` | Index identical to **Save registry index** in this build |
| `qred-registries.tar.gz` | Source files, metadata, index and attribution |
| `qred-offline.tar.gz` | Static app including the service worker, sources and notices. No account backend or Cloudflare Worker. |
| `qred-sbom.cdx.json` | [CycloneDX inventory](#release-sbom) of the offline verifier and its dependencies |
| `qred.sigstore.json` | Detached signature bundle covering all four files |

1. On an independently trusted system, select an approved full commit ID
   and retain it separately. Download the matching CI artifact. Extract the
   outer Actions ZIP into an empty directory. Keep the inner archives closed.
2. Before disconnecting, install a current trusted GitHub CLI. Follow
   [GitHub’s offline instructions](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline)
   to provision and periodically refresh the trust roots independently.
   Run `gh attestation trusted-root > trusted_root.jsonl` in a protected
   location. Keep the trusted CLI, roots and approved revision outside the
   downloaded package.
3. Run this Bash check in the directory with the five files. Set
   `APPROVED_COMMIT` and `TRUSTED_ROOT` from the trusted record. Stop on
   any failure. To check the copy in an installed app, replace the local
   `qred-registry.json` in this test with the saved index from that copy.

```bash
set -euo pipefail
[[ "${APPROVED_COMMIT:?}" =~ ^[a-f0-9]{40}$ ]]
for file in qred-registry.json qred-registries.tar.gz qred-offline.tar.gz qred-sbom.cdx.json; do
  gh attestation verify "$file" --repo greyphilosophy/QRed \
    --signer-workflow greyphilosophy/QRed/.github/workflows/ci.yml \
    --source-ref refs/heads/main --source-digest "$APPROVED_COMMIT" \
    --deny-self-hosted-runners --bundle qred.sigstore.json \
    --custom-trusted-root "${TRUSTED_ROOT:?}"
done
```

Extract verified archives into separate empty directories. Serve the static
app from a trusted HTTPS origin or a loopback web server. Use a clean browser
profile to avoid an older service worker. The archive requires no network
connection for local verification with available keys. Account signing
requires a configured service. Retain the signed set beyond Actions retention
if needed. Check the expected commit every time to reject older valid builds.

The signature identifies the workflow and exact bytes. It cannot prove the
build was safe, authenticate a separately delivered site, or protect a running
browser on a compromised device. For higher assurance, check the files from
an independent trusted device and install onto administrator-controlled
read-only storage. Keep the browser and operating system under separate
integrity controls.

### Release SBOM

CI generates a [CycloneDX 1.5 JSON](https://cyclonedx.org/docs/1.5/json/)
inventory after packaging. The application version is the full commit ID.
Its SHA-256 identifies the exact `qred-offline.tar.gz`. Import the verified
JSON into a CycloneDX reader to inspect components and dependency relationships.

The generator matches browser and web worker build reports to the frontend
lockfile. It adds [reviewed copied assets and embedded OCR packages](THIRD_PARTY_NOTICES.md)
and checks the Go WebAssembly and JavaScript files against their pinned hashes.
Package hashes identify upstream npm archives where available. Separate
`qred:patch-sha256` properties identify QRed patches. The SBOM marks coverage
as incomplete because prebuilt components can contain unidentified code.
It excludes the server-side Worker and build-only tools. The registry index
accounts for public data. A valid SBOM does not establish vulnerability
or license status.

To reproduce the unsigned files from a clean checkout, use the repository's
Node version and GNU tar. Run these commands at the repository root.

```bash
export GITHUB_SHA="$(git rev-parse HEAD)"
(cd frontend && npm ci && QRED_BUNDLE_EVIDENCE=1 npm run build)
node frontend/scripts/offlineRelease.mjs
```

Find the files in `test-artifacts/offline-release/`. Each SBOM has a fresh
timestamp and serial number. If the schema, build evidence or dependency
graph check fails, rebuild from the same revision and review component changes
before signing.

## W3C status mirrors

The [publisher](../.github/workflows/status-lists.yml) checks all configured
public sources at 4:20 a.m. Pacific daily, on manual dispatch from main and
when the source configuration or workflow lands on main. Run
`node scripts/publishStatusLists.mjs` from `frontend` to verify without publishing.
A failed check leaves the previous copy on its original deadline.

QRed.org caches the [California DMV series 1 list 39](https://api.credentials.dmv.ca.gov/status/dlid/1/status-lists/revocation/39)
under its public HTTP caching directives. The [DMV conditions](https://www.dmv.ca.gov/portal/conditions-of-use/)
describe general reuse. Keep response bodies out of Git, logs and release artifacts.
The publisher checks the DID assertion key and signed W3C list. It limits
reuse to the earliest signed deadline, 24 hours from issuance and remaining
public cache lifetime. The list may expire before the next job.

The Worker accepts original bytes only from this repository's main-branch
publication workflow. A short-lived GitHub Actions identity token binds the
source pins, SHA-256 digest and times to the upload. Wrangler provisions the
`STATUS_LISTS` KV binding for Workers. For Pages, bind it separately.
KV writes may take time to propagate. The Worker checks expiry on every
read and returns HTTP 204 if no current copy is available. Inspect the
workflow run and deployed binding on errors. After correcting a failure,
rerun the workflow from main.

### Add a jurisdiction

1. Confirm the issuer permits shared caching. Check that the list fits
   [the supported W3C profile](TRUSTED_ISSUERS.md#w3c-credential-status).
   New proof formats and barcode mappings need separate verification work.
2. Add one object per list to [statusMirrors.json](../frontend/src/registry/statusMirrors.json).
   Use a unique `/registry/status/NAME.json` path with letters, digits, hyphens
   or underscores. Set a public `label` and pin the exact signed HTTPS `id`,
   `issuer`, `publicKeyMultibase` and `purpose` (join sorted purposes with commas).
   Record the public key review date in `keyCheckedAt` (UTC, YYYY-MM-DD).
   Static mirrors also need `keySource`, the public HTTPS key publication.
3. For automatic publication, set `publish.didDocument` to the issuer's
   did:web document URL and `publish.verificationMethod` to its Multikey
   assertion method. Review pins independently before deployment. For a
   separately managed same-origin static mirror, omit `publish` and serve
   the signed JSON at the configured path.
4. Run the read-only check and test offline reuse. The standard app checks
   configured paths at startup. An hourly timer picks up updates while open.
   Reconnecting runs a check missed while offline. After a successful daily publication the app
   skips that source until the next Pacific day starts at 4:20 a.m. Static
   mirrors retain their hourly schedule. Each request has a 12-second limit,
   omits credentials and referrers, bypasses caches and rejects redirects.
   The site sees the fixed paths, IP and time. No scan triggers a download.

## Trusted issuer list

QRed.org ships with `registryConfig = null`. The public builds omit the
archived issuer list. They ignore earlier cached lists and the Worker
returns HTTP 410 for the former freshness endpoint. Optional cheqd checks
use the public resolver directly and need no QRed service or signing key.

For an independent deployment, configure an authority and stage its signed
snapshot using the [administrator guide](REGISTRY_ADMIN.md#publish-and-maintain-the-list).
Both builds copy the supplied file to `/registry/issuers.jws`. With a configured
authority, the offline packager requires this file and checks its signature,
authority and minimum version against the deployment configuration. Only
the app archive includes the signed list. The shared registry index and
source archive stay the same. The public configuration rejects the file.

After deployment, check
that an anonymous GET returns the exact exported bytes with status 200,
`Content-Type: application/jose` and `Cache-Control: no-store`. Check that a
fresh browser caches the authenticated version at startup. Existing
schema 1 files retain their original deadlines. Schemas 2 and 3 require
a new offline signature only on changes.

For current authorization under schemas 2 and 3, deploy the same-origin
[publication check](TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3) with the asset.
Both Worker configurations route `/api/registry/freshness` automatically.
No secret, scheduled job or database is needed. Check a GET with a fresh
`X-QRed-Nonce` of 64 lowercase hex digits. Verify `Cache-Control: no-store`,
the exact nonce, server time and the SHA-256 of the deployed JWS. Check
independent regions after each deployment. A static-only mirror still
supports historical lookup. A missing or mismatched check cannot establish
current authority. Never roll back the file during a code rollback.

When changing authority, replace the pin, authority ID, version floor and signed file together.
Keep the journal and private signing keys off the host and out of CI.
The separate [account entry](TRUSTED_ISSUERS.md#bundled-account-issuers)
is available at `/registry/account-issuers.json`.

## Production deployment for qred.org

The repository's two checked-in Wrangler configurations target **Cloudflare Workers with static assets**, not Pages. GitHub's Cloudflare integration also reports Workers branch previews. This is repository and preview evidence, not confirmation of the active production dashboard settings or deployed revision. The production verifier is expected at `https://qred.org/verify.htm`.

### Workers with static assets (checked-in configuration)

Use the Wrangler configuration matching the configured project root; paths are relative to that configuration file.

| Project root | Config | Worker entry | Static assets directory | Build |
| --- | --- | --- | --- | --- |
| Repository root | `wrangler.jsonc` | `./frontend/worker/index.js` | `./frontend/build` | `npm run build:worker` (root shim installs frontend dependencies and builds Workers static assets without `_worker.js`) |
| `frontend` | `frontend/wrangler.jsonc` | `./worker/index.js` | `./build` | `npm ci && npm run build:worker` (Wrangler also defines the build command) |

The Worker configuration supplies the `ASSETS` binding, sends `/api/*` and `/registry/status/*` to the Worker first, and uses `404-page` handling for missing assets. The root config does not declare `pages_build_output_dir`. Both root npm commands only build; neither deploys. Do not use the Pages-oriented `npm run build` with the Workers configuration: it emits `_worker.js` into the asset directory, which current Wrangler rejects to prevent public exposure of server-side code. CI exercises both builds separately and keeps that protection enabled. Confirm the actual project root, build settings, deploy command, custom domain and production branch in the Cloudflare dashboard before changing them. Do not switch deployment types or manually publish merely to follow this guide.

### Alternative: Cloudflare Pages

For a deliberately configured Pages project, the frontend build supports the Pages advanced-mode Worker bundle:

| Project root | Build command | Build output directory |
| --- | --- | --- |
| `frontend` | `npm ci && npm run build:pages` | `build` |
| Repository root | `npm run build` | `frontend/build` |

The Pages build creates `_worker.js` in the static output for the API routes. Configure the Pages output directory explicitly in the Pages project; neither checked-in Wrangler configuration is a Pages configuration. A successful local build does not itself publish any files.

The frontend supports Cloudflare Pages or Workers with static assets. `frontend/worker/index.js` serves the public-key API and optional account authentication/attestation endpoints. PDF processing and QR generation stay in the browser. Local signatures use user-held keys; Account attestations use a separate QRed authority secret in the Worker. The server never returns that secret or receives user private keys. Each account provider remains disabled until its [configuration](ACCOUNT_ATTESTATION.md) is complete.

Optional Worker variables for a custom public key are:

| Variable | Purpose |
| --- | --- |
| `QRED_DEFAULT_PUBLIC_KEY` | Base64URL-encoded Ed25519 public key. |
| `QRED_DEFAULT_KEY_ID` | Optional key ID. If omitted, the Worker derives it from `QRED_DEFAULT_PUBLIC_KEY`. |

Local signers generate a pair in the browser or open their private key file. Account signers authenticate with a configured provider instead; the Worker signs using its dedicated authority secret.

## Installed app links

Serve the same built homepage at `/` and `/app/` without a redirect. The
manifest keeps the original app ID (`/`) and uses `/app/` for both launch
and scope. Ordinary homepage links and provider callbacks stay in the
browser. Provider redirect URIs stay the same. The service worker still
covers both entry pages and bypasses `/api`. Installation and updates
automatically cache both addresses and the standalone verifier.

Existing Android installs can retain the old link handling until Chrome
updates the installed app. Let the update finish online before relying on
the new launch path offline.

## Cloudflare custom domains

For a Workers deployment, use the Worker's custom domain settings. The following Pages-specific steps apply only if you intentionally use a Pages project.

1. Open the Cloudflare Pages project that builds and deploys the QRed verifier.
2. Add `qred.org` as a Pages custom domain. This is the required apex production hostname.
3. Add `www.qred.org` as an additional Pages custom domain if the site should support both the apex domain and `www`.
4. Wait for Cloudflare Pages to show the custom domain as active and for the TLS certificate status to become valid before publishing QR codes that point at the hostname.

## DNS configuration

Use one of these DNS approaches; prefer Cloudflare nameserver delegation when possible.

### Recommended: delegate DNS to Cloudflare

1. In Cloudflare, add `qred.org` as a zone if it is not already present.
2. Copy the two Cloudflare nameservers assigned to the zone.
3. In GoDaddy, replace the domain's existing nameservers with the Cloudflare nameservers. Do not configure GoDaddy domain forwarding for production traffic.
4. In the Cloudflare zone, let Cloudflare Pages create the required records for the Pages custom domains, or create the records Cloudflare Pages requests during custom-domain setup.
5. Confirm that `qred.org` and, if enabled, `www.qred.org` are proxied through Cloudflare and attached to the Pages project.

### Alternative: keep DNS at GoDaddy

If the domain must continue using GoDaddy DNS, do not use GoDaddy forwarding as the main deployment path. Instead, create the exact DNS records that Cloudflare Pages displays during custom-domain setup. Cloudflare Pages commonly asks for a CNAME for a subdomain such as `www.qred.org`; apex-domain requirements can vary by account and Cloudflare setup, so use the current values shown in the Pages custom-domain wizard rather than guessing.

After records are created in GoDaddy, return to Cloudflare Pages and verify that both the DNS check and the certificate issuance check pass for every configured custom domain.

## Post-deploy smoke test checklist

Before considering production deployment complete, verify all of the following:

- The homepage loads successfully at `https://qred.org/`.
- The verifier route loads successfully at `https://qred.org/verify.htm`.
- The scanner recovers binary seal messages from QR images, collects all chunks, and verifies locally against the selected issuer public key.
- Generated payload QR codes contain standard binary messages. QRed interprets those bytes as signed document records; separate navigation codes open `https://qred.org/`.

A quick HTTP check for the required verifier route is:

```bash
curl -I https://qred.org/verify.htm
```

The response should resolve directly on `https://qred.org/verify.htm`, present a valid TLS certificate, and return a successful HTTP status from the intended Cloudflare deployment. If `www.qred.org` is enabled, also verify the intended `www` behavior, for example:

```bash
curl -I https://www.qred.org/verify.htm
```

## Bootstrap URL and verifier route

QRed payload QR codes encode only the binary seal record in a standard byte segment, with ordinary terminator and padding bytes. They do not contain a bootstrap URL or data hidden after the terminator. The navigation QR opens `https://qred.org/` from the first footer, a readable watermark, or an appended seal sheet. The `/verify.htm` path remains a human-facing verifier route. Retired padding-format QR images must be re-sealed; deploy the stamper and all verifier routes together and refresh saved offline copies.

# Motivation
Use [live deployment checks](LIVE_DEPLOYMENT_CHECKS.md) with the intended full commit SHA and actual provider login trials separately. A green local build or successful branch preview is not production deployment evidence.

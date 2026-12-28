# QRed trusted issuer registry

For a comparison of the signed registry, bundled directories and optional
online key lookups, see the [trust sources table](USER_GUIDE.md#trust-sources).

QRed.org has no W3C registry authority. Its [configuration](../frontend/src/registry/config.js)
disables list synchronization, cache restore and the freshness endpoint.
The [original pin](../frontend/src/registry/registry-public-pin.json) and
[empty signed snapshot](../frontend/src/registry/archived-issuers.jws)
are archived for regression tests. They grant no issuer authority.
Reviewers can choose [independent cheqd accreditations](EXTERNAL_KEYS.md#cheqd-accreditations).

The signed list protocol below is for **independent deployments**. An
[authority workstation](REGISTRY_ADMIN.md) approves issuers and signs a
complete list. A host can distribute the public file without access to
the authority's private keys or individual scans. Each deployment pins its
authority separately from account signers. See the [NAPHSIS assessment](NAPHSIS.md).

## Offline registry index

[The build](../frontend/scripts/publicRegistries.mjs) writes
`/registry/qred-registry.json` and embeds the same index in the main app.
Schema 1 records the source commit and seven source groups. Each group
identifies its publisher, scope and files. Each file has an archive-relative
path, byte length and SHA-256 in lowercase hex. Hash the original bytes,
including line endings. Keep the supplied metadata, certificates, licenses
and signatures with their sources. Dates remain specific to each source.

The index covers Universal Verify, state and territory mobile authorities,
signer revocations, VCI, CISA, ROR and FDIC. Each verifier still applies
its own scope and proof rules. The app uses the compiled copies. It never
imports a replacement from a downloaded index. Account keys stay separate.
Local labels, saved keys, individual cheqd grants and document lookups
are outside the public release.

[Release verification](DEPLOYMENT.md#verify-an-offline-release) authenticates the
index, registry archive and application archive against a selected build.
It cannot establish that a source is current or that a publisher signed
an otherwise unsigned directory. Independently check the source-specific
evidence below.

### Audit one entry

[Find the entry offline](USER_GUIDE.md#audit-a-source-offline). The
[build audit](../frontend/scripts/registryAudit.mjs) adds `audit.records`
and `audit.directories` to the index. The first describes individual roots,
revocation lists and the separate account, status and printed-card keys.
The second supplies common evidence for the large directories. The
[entry reader](../frontend/src/registry/auditEntries.js) joins those details
with the installed issuer and key or domain row on demand. It preserves
shared keys, historical entries and issuers without a key.

A saved record is an unsigned extract. Obtain the named source independently.
Match its scope and identifier before comparing hashes. Confirm the publisher
through a separate channel if the release itself is in doubt. `retrievedAt`
records a known retrieval, including VCI's own issuer lookup. `checkedAt`
records QRed's inclusion check. Where only the latter is available, the
original retrieval time is unknown. A new build never resets either date.

| Evidence | Reproduce the SHA-256 |
| --- | --- |
| Mobile license authority | Extract the indicated certificate from the publication. Run `openssl x509 -in root.pem -outform DER \| openssl dgst -sha256` or hash DER directly. Where `downloadSha256` is supplied, also hash the exact downloaded file. |
| Signer revocations | Hash the DER list, verify its signature with the identified authority and match its update window. The root and the list have separate hashes. |
| SMART Health Card | Check the [snapshot signature](#smart-health-card-directory). For the exact issuer URL, hash compact UTF-8 JSON containing only `crv`, `kty`, `x`, `y` in that order. The base64url digest is the key ID. The record also gives hex. |
| Government, research and bank directories | Locate the host in the referenced release. Hash UTF-8 `JSON.stringify([host, value])` without a newline. The value is the name for CISA or `[name, recordId]` for ROR and FDIC. Compare the original and reduced file digests separately. |
| Printed card or status mirror | Hash the 33-byte compressed P-256 point. Decode printed hex directly. For a Multikey, remove the leading `z`, decode base58btc and strip the two-byte P-256 prefix `80 24`. |
| Account service | Decode the original published Ed25519 public key from base64url and hash the 32 bytes. This pin covers QRed accounts only. |

Only an official publication, an official fingerprint matching the actual
key or a named authenticated public registry can support issuer attribution.
For a new Universal Verify release, match the exact npm file against a public
repository revision before updating the review digest, source and date in
the build audit. The original list includes an email-only Iowa record and
out-of-scope certificates. They remain excluded. The three published
recovered points are for comparison only. No barcode signer pair or local
mdoc override ships in QRed.org. A deployment that adds its own anchors
must document its own evidence.

## Bundled account issuers

[Account issuers](../frontend/src/registry/account-issuers.json) names the
service behind an existing Ed25519 pin. Version 1 lists QRed at
`https://qred.org` for `QRedAccountAttestation` only. The effective time
comes from the original public pin commit `35f6a87` in UTC. A null end
date means the release sets no cutoff. Scope is the QRed account service,
with no governmental jurisdiction. This identifies who signed an account
attestation. It conveys no authority over the document's subject matter.

After a native v4 signature verifies, [accountIssuer.js](../frontend/src/registry/accountIssuer.js)
requires the exact key ID and full public key in both the entry and
[installation pins](../frontend/src/trustedAuthorities.json). Exactly one
active issuer and an active key must cover the signed time. Local v3, v6 and v7 signatures
and W3C proofs never consult this list. Attestation attribution
describes a historical signature and makes no claim of live status.

The build publishes the same JSON at `/registry/account-issuers.json` for
inspection. This copy is unsigned and has no authority as a download.
Both verifiers use the copy compiled into the trusted release. The signed
snapshot parser rejects these records. Changing the public file on a host
alone cannot add, remove or rename a trusted key.

When rotating, independently confirm the new Ed25519 key, update both
bundled files, set the prior key's exclusive cutoff, increment the account
list version and distribute an authenticated release. Keep prior pins for
historical verification only while trusted. For a compromised authority,
remove the pin as well as revoking its entry and replace offline copies.
A name change or state flag alone does not disable native verification.
See [account setup](ACCOUNT_ATTESTATION.md) for Worker configuration.

## Public directories in the verifier release

[GitHub Actions](../.github/workflows/mobile-trust.yml) checks automatic sources
at 14:37 UTC daily, on demand and when the updater changes. Illinois and Montana
require [manual review](#manual-publication-review).
The checks use fixed public sources. None runs in response to a scan.
The browser uses the compiled data and never installs keys from the public
audit links. A new app release updates those copies. Devices with cached
copies continue using their installed data and dates.

Use the pinned Node version. For a clean checkout, install the locked dependencies
with `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in `frontend` for
these registry checks. Run the commands below from the repository root.
`--check` validates local input without a network connection. `--update`
checks the upstream release. Inspect proposed data and metadata in Git,
review key changes and rerun the tests. The job stages only the data files
for its source. A pending review holds further proposals for that source,
except for [signer revocations](#mobile-license-signer-revocations).

For signer revocations, the job rechecks both snapshots against the trusted
roots on main. It appends a commit to the existing bot PR only when a signed
list advances in both number and publication time. Each issuer keeps its
newest verified list even if another source fails. Identical signed bytes
retain their original check date. The branch name identifies the initial
proposal. Review the latest commit and its CI results after every refresh.
The job stops for manual inspection on conflicting lists, manual edits,
unexpected files, draft reviews or a concurrent branch update. Review the
affected PR before rerunning the job. Merging remains a separate decision.

If Actions cannot open a PR, the job summary links to the proposed branch.
After resolving the failure, rerun the failed job. It reuses the branch only
if its sole parent matches the run’s base and its entire tree matches the
validated proposal. If either differs, inspect the comparison manually.
Approve CI execution if prompted, then review the source and wait for all
required checks before merging.
A failed check leaves the deployed files unchanged. No signing key or
credential data is required from the reader.

The .gov, FDIC, ROR and VCI directories load as separate versioned files. The
browser can reuse each unchanged directory when application code changes.
The [shared snapshot writer](../frontend/scripts/updateRegistrySnapshot.mjs)
stages data, any detached signature and release metadata before replacing
files. It publishes the release last. If a replacement fails, it restores
replaced files in reverse order. If a restore also fails, inspect the recovery
directory named in the error before retrying.

### Government domain directory

`node frontend/scripts/updateDotGov.mjs --update` resolves the latest revision
of [CISA’s current-full.csv](https://github.com/cisagov/dotgov-data), downloads
that revision over HTTPS and checks the format and revision order. The CSV is
not signed. The [release record](../frontend/src/registry/dotgov/release.json)
identifies the source commit, original SHA-256 and reduced directory SHA-256.
Only registered domain and organization names enter the list. Contact details,
address columns and DNS data stay out. A contact-only change does not rewrite it.

[Domain context](../frontend/src/registry/DomainContext.jsx) requires an eligible
verified `did:web` method or an authenticated, recognized QRed Google account
attestation with a provider-sourced name. A subdomain matches only at a DNS
label boundary. CISA includes on-hold registrations. Its metadata says nothing
about current control of a subdomain, the named individual, a signing key or
the documents someone may issue. It never changes a trust decision.

### Research Organization Registry

The [ROR domain index](../frontend/src/registry/ror/domains.json) comes from the
[public CC0 release](https://ror.readme.io/docs/data-dump). QRed uses the same
verification conditions as for CISA. It matches a complete lower-case host
against the `domains` field of active records, retains the display name and ROR
ID and drops repeated domains. It never infers a domain from a website link,
matches an unlisted subdomain or sends a request about a particular host.
Keep the CISA parent registration separate when both apply. Organization
metadata cannot establish identity, employment or authority.

Run `node frontend/scripts/updateRor.mjs --update` using Node and Python 3.
The updater resolves Zenodo concept 6347574 to a numeric release over HTTPS.
It accepts open CC0 v2 releases and checks the version, size and published
MD5 checksum before processing the ZIP's CSV with the Python standard library.
The [release file](../frontend/src/registry/ror/release.json) records SHA-256
digests of both the original archive and reduced index. These are reproducibility
checks on unsigned data. An unchanged version requires only a metadata check.
The offline `--check` and the app do not need Python.

### Bank websites

The [FDIC BankFind Suite](https://api.fdic.gov/banks/docs) lists websites
reported by financial institutions. QRed applies the same verification
conditions as for CISA. The [offline index](../frontend/src/registry/fdic/domains.json)
maps an exact lower-case host to one active institution's name and FDIC
certificate number. Shared hosts and addresses with non-root paths are
excluded. QRed preserves `www` and never infers a parent or a subdomain.
This identifies a reported website only. The FDIC number is a directory
identifier. It carries no signing key and cannot verify an account,
employment, insurance status, payment or document.

Run `node frontend/scripts/updateFdic.mjs --update`. The fixed institutions
query selects active records and requests `NAME`, `CERT` and `WEBADDR`.
The updater checks the response counts, query parameters, identifiers
and source revision before proposing a changed index. The [release
file](../frontend/src/registry/fdic/release.json) records the FDIC index
creation time, inclusion check time and SHA-256 digests of the unsigned
response and reduced data. An unchanged directory keeps its inclusion date.

### SMART Health Card directory

`node frontend/scripts/updateVci.mjs --update` obtains the
[VCI Directory](https://github.com/the-commons-project/vci-directory)
snapshot and detached signature. The updater pins the certificate file
digest, verifies the SHA-512 signature over the original bytes and checks
the signing certificate dates, schema, issuer URLs, key material, counters
and retrieval times. Updates must be at most seven days old when retrieved.
Older publications, changes at an identical timestamp and backward issuer
retrieval dates fail. A new signing certificate requires separate review.
The installed snapshot remains usable offline. The build rechecks the exact
signed data and its [release metadata](../frontend/src/registry/vci/release.json).

To audit a released copy, compare the files under `/registry/vci/` with the
repository commit. In that directory, run the following in Bash.

```sh
openssl dgst -sha512 -verify <(openssl x509 -in vci_snapshot.crt -pubkey -noout) \
  -signature vci_snapshot.sig vci_snapshot.json
```

Check the pinned certificate separately against the publisher. The signature
authenticates the snapshot. Each issuer entry has its own `lastRetrieved`.
An older entry can verify a historical signature without establishing that the
key is still published. The verifier reports when another issuer URL lists
the same key. The directory applies only to [SMART Health Cards](https://spec.smarthealth.cards/).
No patient data or per-issuer query goes to the directory. An
[optional issuer lookup](EXTERNAL_KEYS.md#smart-health-card-issuer-keys)
can check a missing key only after approval. It never changes the snapshot.

## mdoc authority certificates

ISO mdocs use a certificate trust store distributed in the verifier release.
An operator’s signed issuer registry can supply W3C verification keys. Its DID keys and
the QRed account attestation entry grant no mdoc authority.

### Public mobile license list

QRed ships the standalone [Universal Verify trust list](https://github.com/universal-verify/trust-list)
from `@universal-verify/trust-list`. The [original data](../frontend/src/registry/universal-verify/trust-list.json)
and [release record](../frontend/src/registry/universal-verify/release.json)
are compiled into the app. Neither the AAMVA Digital Trust Service nor
a combined list supplies this data. A scan contacts no registry.

The [scope policy](../frontend/src/mdoc/universalVerify.js) identifies reviewed
US state authorities by jurisdiction, government name and HTTPS source host.
Only `org.iso.18013.5.1.mDL` with disclosures confined to `org.iso.18013.5.1`
qualifies. The authority certificate must have the listed subject key identifier.
The issuer and document signer certificates must match on country and state.
The certificate profile below still applies. Records outside this scope remain
in the original file for audit. The list confers no authority for QRed seals,
printed license barcodes, W3C credentials or vital records.

The [daily job](../.github/workflows/mobile-trust.yml) checks npm outside the app
and proposes changes by pull request. The updater validates the registry signature
over the package name, version and archive integrity, verifies the archive and
checks the data format, certificate bounds and license. npm authenticates the
package distribution. Reviewers must check changes to the authorities and keys
against their independent sources. The publisher’s release time comes from npm
metadata. The check date records when QRed validated the packaged copy for
inclusion. An unchanged run leaves that date alone.

To reproduce the checks from the repository root, use the pinned Node version.

- Run `node frontend/scripts/updateMobileTrust.mjs --check` for the offline build checks.
- Run `node frontend/scripts/updateMobileTrust.mjs --update` to verify the public
  release, then review `git diff -- frontend/src/registry/universal-verify`.
  Only newer 0.2.x releases can replace the local files. A changed release line,
  signing key or license requires a separate review.
- Review source changes, authority scope, key rotations and removals. Approve
  the CI run for the bot PR if prompted. If repository settings block Actions
  from opening PRs, the job summary links to the proposed branch for review.
  Merge after tests pass. Failed checks leave the deployed release intact.
- Compare the public files under `/registry/universal-verify/` with the release
  commit. About QRed shows the SHA-256 digest of the exact list used on the device.
  The deployment probe checks all three public files byte for byte.

### State certificate publications

[Colorado](https://dmv.colorado.gov/applewallet),
[Georgia](https://dds.georgia.gov/georgia-licenses-ids-and-permits/ga-digital-id),
[Illinois](https://www.ilsos.gov/departments/drivers/mobile-id/support.html),
[Montana](https://mvdmt.gov/mobile-id/id-in-apple-wallet/),
[New Mexico](https://www.mvd.newmexico.gov/nm-drivers-licenses-ids/new-mexico-mobile-id/),
[Ohio](https://bmvonline.dps.ohio.gov/home/Certificate) and
[Puerto Rico](https://www.idmovil.pr.gov/) publish mobile license roots.
The [reviewed records](../frontend/src/registry/state-mdl/authorities.json)
pin the source, available publication month, certificate DER digest and key identifier.
Colorado, Illinois, Montana, New Mexico, Ohio and Puerto Rico reference certificates
in Universal Verify.
Montana publishes a single PEM certificate. Compare its decoded DER bytes,
allowing different PEM line wrapping. The other records also pin download bytes.
QRed independently verifies each against its jurisdiction’s pin.

For New Mexico, the daily monitor checks the link immediately after each
IACA certificate notice. Repeated notices must agree on the reviewed URL.
It compares the entire ZIP with its SHA-256 digest without unpacking it in CI.
When reviewing a change, compare the DER of `NM Mobile Credential Root.cer`
with the bundled root. The separate `NM Mobile Credential Root_Link.cer` has
the same public key but a different issuer key and validity period. Only the
reviewed self-signed root qualifies. The signer revocation list has a
[separate check](#mobile-license-signer-revocations).

Only the pinned Illinois root can carry a noncritical Extended Key Usage
extension with the sole purpose of mDL document signing. This exception
requires the exact certificate digest, state publication and `US-IL` scope.
Document signers still require a critical signing purpose. Illinois has no
included revocation list. Its signer revocation status remains unknown.
Ohio and Puerto Rico publish a nine-bit Key Usage field. Only those two
exact DER digests may use that encoding, with only certificate signing and
CRL signing set. This exception never applies to a leaf or local override. Georgia’s October 2026
certificate supplements the prior listed root. The same document, namespace,
jurisdiction, key and chain restrictions apply. A duplicate of the same
certificate receives state attribution and counts once. Distinct matching
roots leave the issuer unrecognized.

`node frontend/scripts/updateStateMdl.mjs --update` checks all cached records
offline, then compares the publication links and certificates for the
automatically monitored sources. It skips the Illinois and Montana websites. A changed link or file
requires independent inspection of the certificate, key identifier, validity
and scope before updating the pins. The job cannot install a replacement.

The read-only state monitor also runs on same-repository pull requests
that change this check, its workflow or the pinned records. Each timed-out URL
gets one retry with a fresh deadline. The monitor checks the remaining URLs
after a timeout and names any it could not reach. A timeout, HTTP error,
changed link or changed certificate fails the check. The monitor never
advances a review date.

#### Manual publication review

The [Illinois terms](https://www.ilsos.gov/privacypolicy.html) prohibit
automated queries. Montana has declined automated requests from the runner.
The upstream package and available signed revocation lists remain monitored.
Local certificate and chain checks stay enabled.

1. Open the [Illinois support page](https://www.ilsos.gov/departments/drivers/mobile-id/support.html)
   or the [Montana wallet page](https://mvdmt.gov/mobile-id/id-in-apple-wallet/)
   manually. Confirm the IACA link matches the reviewed record and save the file.
2. Run the applicable command below from the repository root. It checks the
   Illinois archive digest or the decoded Montana certificate against the
   reviewed pins offline. Neither command installs anything.
   - `node frontend/scripts/updateStateMdl.mjs --review US-IL /path/to/IACAroot.zip`
   - `node frontend/scripts/updateStateMdl.mjs --review US-MT /path/to/MT-mDL-root-certificate.cer`
3. If the link or file changes, review the issuer publication, archive, PEM,
   DER, key identifier, certificate profile and dates before proposing new pins.
   Retain the last reviewed copy until the replacement passes review.

### Mobile license signer revocations

The [offline lists](../frontend/src/registry/crl/lists.json) include each signed
list in base64 DER and a reproducible index of document signer certificate
serials. See the [release digest](../frontend/src/registry/crl/release.json).
The sources cover four Arkansas wallets (Apple, Google, IDEMIA and Samsung),
California, Colorado, two Georgia authorities, Hawaii,
Montana, New Mexico, Ohio and Puerto Rico. See About QRed for each source, publication,
next scheduled update and inclusion dates.

After installing frontend dependencies, run
`node frontend/scripts/updateCrl.mjs --update`. Each endpoint and
authority digest is reviewed in [the updater](../frontend/scripts/updateCrl.mjs).
The Hawaii and Puerto Rico certificates encode HTTP distribution points.
The updater matches each full address against its pin, then uses HTTPS
on the same host and path. Arkansas uses the four exact HTTP addresses in
its pinned certificates. Only the scheduled updater or a manual update
contacts them. The browser links to the DFA HTTPS page. An intermediary
can withhold a list or replay a still-current copy, but the updater checks
the wallet-specific issuer and signature and rejects rollbacks.
Redirects are disabled. Only complete, direct
lists for that authority qualify. The updater checks
authority identifiers, distribution point, signature, validity, number and
serials. Only the four Arkansas pins allow extension-free v1 lists.
Those lists have no counter or authority key identifier. Signed issue time
must strictly advance for changed lists. Once numbered, a list must also
advance its counter and cannot revert to v1.

The four initial Arkansas lists were already overdue when retrieved on
December 28, 2026. Only those exact signed digests and inclusion time
qualify for historical storage. Their October 1 deadlines remain unchanged.
The updater requires a current replacement for each wallet. Failed sources retain their last reviewed
copies while other sources can advance. If no source succeeds the job fails.
The offline build rechecks the signed bytes and reproduces each index.
No address from an imported document is fetched.

A file or wallet result checks the verified signer certificate serial under
the exact issuing root. Listed serials block disclosure, including when an
update is overdue. The absence of a serial speaks only to that list as of
publication. Future, outdated or missing lists leave current status unknown.
Individual license revocation remains outside this check.

### Additional deployment authorities

To configure a deployment, independently obtain and authenticate the public
DER certificate of the issuing authority (IACA). Confirm the organization's
authority over the document type and namespaces before adding a record to
[trustAnchors.json](../frontend/src/mdoc/trustAnchors.json). Each record
has an `issuer` display name, `certificate` (standard Base64 of the public DER),
one exact `docType` string, and a `namespaces` array. Only configure the
types and namespaces the authority may issue. The additional local list starts empty.
An explicit `trustAnchors` argument to the verifier replaces both defaults,
including when the argument is an empty array.

The credential supplies one P-256 document signer certificate. Its critical
key usage permits digital signature and its critical extended key usage
specifies mDL document signing (`1.0.18013.5.1.2`). The configured IACA
directly signs that certificate. The IACA must be a self-signed CA with path
length zero and certificate/CRL signing usage. Its subject country must match
the document signer's country, as must its state or province when present.
Recognition requires both certificates to cover the signed time and the
time of review, and exactly one configured authority to match the signed
document type and every disclosed namespace. Publish pin additions, removals and
replacements through an authenticated verifier release. Previously prepared
offline copies retain their installed pins until updated. The checker uses
no live certificate directory, CRL or OCSP service.

## Restricted registry authentication

[Restricted sessions](BROWSER_CRYPTO.md#restricted-session-in-the-app)
accept one release-bound Ed25519 proof. The build takes the exact middle
segment of the standard `public/registry/issuers.jws` as the payload.
The detached signing input is the unpadded base64url of the compact UTF-8
header below, a period and that unchanged payload segment. Preserve field
order. The key ID is the independently pinned, canonical, unpadded base64url
encoding of the 32-byte public key.

```json
{"alg":"Ed25519","typ":"qred-issuer-registry+jws","kid":"<publicKey>"}
```

The [operator](REGISTRY_ADMIN.md#restricted-browser-release) exports the
64-byte signature as unpadded base64url. The restricted browser checks
the signature with the Go module. It enforces canonical encoding, schema,
authority, minimum version, issue time and schema 1 expiry. It never uses
a key from the snapshot. Missing or invalid material leaves the list
unavailable. The browser skips network confirmation and shared storage.
Schemas 2 and 3 have no live freshness confirmation in this profile.
The deployment owner must enforce a minimum release to prevent rollback
of the entire application and its pins.

Module details reports the signed list separately. Authenticating the list
does not enable other credential formats or change account authority pins.
The standard client follows the distribution rules below without falling
back to the Ed25519 proof.

## Distribution and signature

1. Install the authority ID, a positive minimum version and 1–8 public pins
   in the verifier release via [config.js](../frontend/src/registry/config.js).
   Each pin contains exactly `kid` and `jwk`. IDs within a key set are unique.
   New authorities use ML-DSA-65. Their public JWK has exactly `kty`
   = `AKP`, `alg` = `ML-DSA-65` and `pub`, the unpadded base64url
   encoding of the 1,952-byte public key. Existing ES256 authorities use
   `kty` = `EC`, `crv` = `P-256`, and `x`, `y` as unpadded
   base64url encodings of 32-byte coordinates. All pins in one release
   must use the same registry algorithm. Distribute the release via an
   independently authenticated channel. A registry cannot add a pin.
2. Serve `GET /registry/issuers.jws` on the app's HTTPS origin as
   `application/jose`, status 200, without redirects. Maximum 2 MiB after
   HTTP decoding. Use [compact JWS](https://www.rfc-editor.org/rfc/rfc7515)
   with a protected header containing exactly
   `{"alg":"ML-DSA-65","typ":"qred-issuer-registry+jws","kid":"board-1"}`
   using the deployed key ID and its pinned algorithm. No padding, outer whitespace, BOM or final
   newline. The header segment is at most 512 ASCII characters.
3. Both header and payload are UTF-8 JSON objects in compact ECMAScript
   `JSON.stringify` form. Preserve property order as supplied. Re-serialization
   must reproduce the decoded JSON bytes, which excludes duplicate names,
   extra whitespace and alternative number spellings. Sign the ASCII
   base64url header, a period and the base64url payload using
   pure ML-DSA-65 with the empty context specified by
   [RFC 9964 §5](https://www.rfc-editor.org/rfc/rfc9964.html#section-5).
   The raw signature is 3,309 bytes (4,412 unpadded base64url characters).
   Node signs locally via `jose`. The browser verifies the exact encoded
   signing input under the [browser ML-DSA policy](COMPACT_SEALS_V3.md#browser-ml-dsa-providers),
   including on cache restore. A legacy ES256 installation verifies its 64-byte R || S
   signatures with `jose` and Web Crypto. The protected header must match
   the installed pin. Both profiles use the same payload schema and
   monotonically increasing snapshot versions.
4. Require matching authority, version at least the installed floor, valid
   schema, and issue time no later than the device clock. The schema and
   actual checks are in [protocol.js](../frontend/src/registry/protocol.js).
   Unverified header or storage metadata can reject input but cannot
   authenticate it.

## Payload schema

All properties listed for each record are required. Unknown fields and
schema versions are rejected. A new security policy, algorithm, key format
or identifier profile needs a coordinated schema change. All schemas can
carry additional credential type names without enabling new parsers.
The schema number is independent of the authority's publication sequence.

| Snapshot field | Constraint |
| --- | --- |
| `schema` | Integer 3 for new signatures. Integers 1 and 2 for legacy snapshots. |
| `authority` | Operator token, independent of issuer IDs |
| `version` | Strictly increasing positive integer through 2^53 − 1, including across signing-key changes |
| `issuedAt` | UTC time the authority signed this version |
| `refreshAfter`, `expiresAt` | Required only in schema 1, strictly after issue and in increasing order, total span at most 31 days. Forbidden in schemas 2 and 3. |
| `issuers` | Array of 0–4096 issuer records, unique exact IDs |

All dates use `YYYY-MM-DDTHH:mm:ssZ` with optional 1–3 fractional second
digits before Z, valid calendar dates and no leap seconds. Intervals
include the start and exclude the end. Tokens (including authority, kid,
type, DID path segments and fragments) match
`[A-Za-z0-9][A-Za-z0-9._-]{0,63}` in full. Compare IDs case-sensitively.

| Issuer field | Constraint |
| --- | --- |
| `id` | Canonical HTTPS URL (origin with or without slash, or a path) without credentials, port, query or fragment, or a constrained web DID. Maximum 256 characters. |
| `organization`, `jurisdiction` | Trimmed display strings, 1–160 UTF-16 units. Reject control characters, bidi controls, lone surrogates and replacement characters. |
| `domain` | Exact lowercase ASCII hostname of the ID, 2 or more labels, maximum 253 characters, maximum 63 per label. Alphanumeric label ends, interior hyphens allowed, alphabetic final label of at least 2 letters. No wildcard, IP literal or internationalized label. |
| `credentialTypes` | 1–64 distinct type tokens. The scanner checks `BirthCertificateCredential` and `AamvaDriversLicenseScannableInformation` independently. |
| `effectiveAt`, `expiresAt` | Increasing timestamps for authorization |
| `state` | `active`, `suspended` or `revoked` |
| `keys` | 1–64 key records with distinct IDs and material within the issuer. All approved keys apply to all listed types. |

| Key field | Constraint |
| --- | --- |
| `id` | Bare `did:key:` plus the exact multibase value, or a web DID with a required `#fragment`. Method IDs must not map to conflicting public material across the list. |
| `publicKeyMultibase` | `z` and 48 base58btc characters encoding the P-256 multicodec prefix 0x80 0x24 and a compressed SEC1 point (0x02 or 0x03 and 32 bytes). The CLI checks curve membership during enrollment. The reader requires a usable key to verify a proof. |
| `effectiveAt`, `expiresAt` | Start inclusive, end exclusive. Schema 3 permits equal dates. Reversed dates are invalid. |

Schema 3 uses exactly these four key fields. An empty interval excludes
every claimed signing date, including backdated signatures. Keep the
public key available for mathematical verification. All aliases of the
same public material must agree on exclusion. No incident details or
per-key status flags travel with the list. A normal end date preserves
the earlier window. A claimed signing date in that window is not
independent evidence of when the signature was made or the page printed.

Schemas 1 and 2 require strictly increasing dates and a fifth key field
`state` (`active`, `retired` or `revoked`). All schemas keep the separate
issuer state and require strictly increasing issuer dates.

The [did:web](https://w3c-ccg.github.io/did-method-web/) subset accepts
`did:web:domain` and up to eight colon-separated path tokens. No encoded
delimiters, ports, slash paths or queries. The complete ID or method is at
most 256 characters. Web method controllers must match the issuer domain,
and must equal the entire issuer DID when it is a web DID. A government
name such as `did:web:fictional.gov:records#one` needs the same independent
approval as any other. Enrollment establishes the binding out of band.
Registry matching uses only the signed list and never contacts the issuer.
A separate [optional key lookup](EXTERNAL_KEYS.md) can contact a displayed
host with permission. It supplies evidence for a signature check only.
It cannot edit this list, establish current authorization or supersede a
known registry decision. The registry schema continues to exclude cheqd
identifiers. JSON-LD contexts are local and individual status is unchecked.

## Synchronization and decisions

When an independent operator configures a list, [sync](../frontend/src/registry/sync.js) starts with the main app and
schedules hourly checks while open. It reauthenticates the last signed
local copy on startup and other tabs' storage updates. Online fetches
omit credentials and referrer, bypass HTTP and service worker caches, and
use a 12-second abort timer and bounded stream. New commits require Web
Locks and writable local storage. A per-authority lock serializes the
version comparison and one storage write. The key is
`qred.registry.v1.<authority>`. The normal entry contains only the JWS, its
version and issue time, plus 192 bytes of reserved whitespace for new writes. A replacement needs a higher version and a
nondecreasing issue time. The schema number cannot decrease, even across
key changes or pending updates. Reauthenticating the same header and payload
can repair a damaged signature. A failed update retains the prior
authenticated copy. Downloaded expired or future snapshots cannot replace it.

If a newer authenticated publication cannot be saved, the reader withholds
the older result. The reserved space allows an emergency checkpoint beside
the old signed copy even under quota pressure. It contains the newer version,
issue time and SHA-256 hash of the JWS signing input. Only a verified retry
of the same signed content or a later publication can restore authorization.
A completely inaccessible store can enforce this restriction only in the
open tab. Restore access and synchronize before relying on another session.

### Publication freshness for schemas 2 and 3

The offline signature authenticates the complete list until superseded.
An issuer, authorization or key change requires a higher signed version.
There is no daily signing job. Issuer, key and credential dates still apply.
A static host alone supports authenticated cache updates and historical
lookup. Current authority also needs a successful background check.

1. After validating and committing the JWS, including when rechecking the
   same version, the browser generates a fresh 32-byte random value. It
   makes a same-origin HTTPS `GET /api/registry/freshness` with the 64
   lowercase hex digits in `X-QRed-Nonce`. Both requests omit credentials,
   referrer, query strings and request bodies. Both bypass caches, reject
   redirects and share one 12-second timeout. Neither depends on a scan.
2. The [Worker](../frontend/worker/index.js) reads only the deployment's
   fixed public asset through `ASSETS`. It returns non-cacheable JSON
   with `nonce`, `sha256` (lowercase hex of **all** JWS file bytes, including
   the signature) and `checkedAt` (server UTC milliseconds since the Unix
   epoch). The digest binds the version and authority as well as the list.
   HTTPS authenticates this live response. It has no independent signature,
   grants no enrollment rights and cannot be used as offline proof.
3. The [client](../frontend/src/registry/clock.js) requires a secure
   context, status 200, at most 512 response bytes, a matching nonce and
   hash, server time at or after publication, and at most 60 seconds of
   clock disagreement. The browser uses the server time plus elapsed
   monotonic time, accounting for the full round trip at expiration
   boundaries. A confirmation belongs only to that tab and exact publication.
   It lasts at most an hour. A clock discrepancy over 60 seconds,
   a newer list or a reload invalidates it. A check arriving after a
   newer cached version cannot refresh the old decision.
4. A missing or failed check confers no new trust. The last authenticated
   list still supplies offline keys, signed states and historical matches.
   An earlier confirmation is usable only within its original window.
   After a cold offline restart, the browser can show a matching listing
   but always withholds current authorization. Static-only operators get
   this same result. The verifier stores no reusable timestamp assertion.

### Decisions

| Evidence | Decision |
| --- | --- |
| Current, confirmed schema 2 or 3, or schema 1 before its signed refresh deadline | Evaluate exact issuer, method, key material, credential type, dates and states |
| Stale, missing or aged schema 2 or 3 confirmation or schema 1 from refresh deadline | Historical information only, even when the network is down |
| Expired, schema 1 from signed expiration | Cached records may explain a signature. Current authorization is unknown. |
| Unavailable, including missing pins, no authenticated copy or clock before issue | No affirmative recognition. Self-contained keys may still verify signatures. |

The review distinguishes the signed publication date from the last successful
check on this device. A separate `qred.registry.lastCheck.v1.<authority>`
entry holds only the SHA-256 of the signing input and the check time. Schema 1
uses the device time after an authenticated download. Schemas 2 and 3 use
the server time after a successful publication check. This editable local
history is for display only. A missing, mismatched or future timestamp is
omitted. It has no effect on signature verification or current authorization.

A stale list can still show **Issuer recognized in saved list** when the
proof matches the approved key, issuer, type and claimed signing window.
The review notes that later changes may be missing and keeps explicit
warnings for suspensions, revocations, exclusions and mismatches. The
current authorization flag remains false. A signed schema 1 expiration
continues to apply.

The UI shows both dates in local time. It reevaluates
on registry updates, time boundaries and visibility changes. It uses the
actual key material verified at scan time. A missing web key leaves the
signature unchecked and fields hidden. Scan again after synchronization
or use the optional lookup if offered.
A mismatched signature also withholds fields. An embedded key can sign a
claim about any issuer, so the exact approved pair is essential.

Authorization requires an active issuer and key at both proof creation
and review time, the exact credential type, and a currently valid credential.
A retired key can verify a historical signature. The proof time comes
from the signer and provides no independent timestamp. Suspension, key
revocation and issuer revocation all withhold current authorization.
Check [individual status](#w3c-credential-status) separately. A verified signature still opens independent printed
field comparison, including possible differences and uncertain OCR readings.
The issuer list has no effect on QRed-native seals or account trust.

## Printed license signatures

The [three state keys](../frontend/src/vc/barcodeKeys.js) come from Ryan
Fahey’s [published public points](https://github.com/Ryan5453/Ryan5453/blob/282254f6b754a1129a106915881f71609edbe3e6/src/lib/verifyId.ts).
A match under a recovered key leaves issuer authority unconfirmed. A mismatch
can reflect changes to the data or a different signing key. Fingerprints
identify the exact compressed point used for the check.

[AAMVA v12](ARCHITECTURE.md#printed-license-signatures) omits the signer
certificate and key ID. The [deployment list](../frontend/src/vc/barcodeAuthorities.json)
starts empty. To add a reviewed signer, confirm its origin, permitted use
and issuer scope independently. Add one object per pair and rebuild the app.

| Property | Required value |
| --- | --- |
| `iin` | Six-digit issuer number as text |
| `issuer` | Verified issuer name |
| `jurisdiction` | Certificate subdivision code such as `US-VA` |
| `root`, `signer` | Base64 DER IACA root and barcode document signer certificates |

The [checker](../frontend/src/vc/barcodeCertificates.js) tries up to 64
pairs per number. It requires one matching current chain, matching regions,
key identifiers, a P-256 signer and the barcode signing purpose
`1.3.6.1.4.1.66845.3`. SHA-1 is used only for the certificate key identifier.
A known signer revocation blocks review. Missing or stale revocation
evidence cannot confirm current status. QRed never follows certificate URLs.
Mobile license trust alone grants no barcode authority.

If no pair is configured for the number, a reviewer can supply both public
certificates for this check. The app keeps issuer authority unconfirmed and
does not store the files. Neither profile establishes individual license
status, current driving privileges, physical card originality or holder identity.

### Review a printed license key

[Local recovery](USER_GUIDE.md#check-a-printed-license-signing-key) can
identify a key common to three barcodes. Someone who controls a different
key can sign three plausible samples. A typed fingerprint only records a
comparison against the value supplied by the reviewer.

Before adding a new key to the verifier, obtain its fingerprint or public
point through an independently authenticated issuing authority channel.
Check the six-digit issuer number, signature field and signing scope against
that source. Compute SHA-256 over the 33-byte compressed P-256 point and
compare it with the independently obtained value. If provenance is missing
or the values differ, leave the key out.

Record the public source, scope and digest for review in the pull request.
Update the [exact set of reviewed fingerprints](../frontend/src/vc/printedSignature.test.js)
and test a positive sample and a changed signed field with fictional data.
Never include real cards, barcode data or card identifiers in the review.
The three existing recovered keys remain explicitly unconfirmed.

## W3C credential status

The main app checks a subset of [Bitstring Status List v1.0](https://www.w3.org/TR/vc-bitstring-status-list/).
[Save a list](USER_GUIDE.md#check-individual-credential-status) before scanning.
A signed list states what the signing key reported at a given time. It
cannot establish the issuer’s identity, legal authority or a live result.

- Birth certificates and generic text credentials accept one
  `BitstringStatusListEntry` or an array with one entry per supported purpose.
  Use distinct entry IDs if supplied, one-bit entries, exact HTTPS list identifiers, decimal string indexes
  and `revocation`, `suspension` or `refresh`. Unsupported shapes stop review.
- The W3C license reader also supports the barcode draft's
  [terse entry](https://www.w3.org/TR/vc-barcodes/). For each purpose it uses
  `base/purpose/floor(index / 131072)` and the remainder within a 131,072-bit
  list. The [California DMV profile](ARCHITECTURE.md#w3c-pdf417-barcodes)
  instead uses 67,108,864 bits per revocation list. Divide the unsigned
  32-bit index by that length and use the remainder within the list.
  Require series 1, 2 or 3 on the production host and the pinned
  `did:web:credentials.dmv.ca.gov#vm-vcb-1` key for both proofs.
  The DMV list may also include a signed name and description.
- Supply a JSON `BitstringStatusListCredential` with only the Credentials v2
  context in an array, a list `id`, string issuer, one `BitstringStatusList`
  subject and one P-256 `ecdsa-rdfc-2019` assertion. Use UTC dates.
  A `did:key` verification method carries its key. For a supported web or
  cheqd DID method, use the mirror's pinned key or import a JSON object
  with `credential` (the signed list) and `publicKeyMultibase` (its public key).
  This key can check the list only. It never supplies a missing document key.
- Authenticate the list on import and restore. Match the **same full public
  key and issuer** as the independently verified document, list ID and purpose.
  Delegated list signers and rotated keys require a separate policy.
  Decode unpadded multibase base64url and one bounded gzip stream. Require
  16 KiB through 1 MiB expanded for general lists. Only an authenticated
  California DMV partition uses exactly 8 MiB. Count from the most significant bit.
  An out-of-range index cannot produce a clear result.
- Order versions by signed proof creation time, or `validFrom` if absent.
  Observe both validity boundaries. QRed limits offline evidence to 24 hours
  from the signed version time or a shorter signed `ttl` in milliseconds.
  Reimport cannot extend this window. A list older than the credential proof
  cannot establish its status. Check the device clock.
- Updates preserve length and purpose. Reject rollback, conflicting versions
  and clearing any revocation or refresh bit. Suspension can be lifted.
  If a newer authenticated version exceeds available space, reserve a small
  checkpoint to withhold the superseded copy until that version or later fits.
  Clearing browser data or forgetting a list removes local rollback history.
  Local tampering or an incorrect clock can defeat freshness checks.

The standard app uses Web Locks and `qred.w3c.status.v1` in local storage.
Allow at most 32 signed lists, 256 KiB per input and 2,097,152 characters total
including metadata. These public copies stay outside the shared registry
archive. The on-device list view shows the public key, SHA-256 of the
signed credential serialized with `JSON.stringify` in stored key order and
the local save time when available. This unsigned device timestamp has no
effect on freshness. Restricted sessions do not use them. [Configured mirrors](DEPLOYMENT.md#w3c-status-mirrors)
update independently of presentations. For automatic publications, both
CI and the browser require the pinned list ID, issuer, assertion method,
full key and purpose. CI rechecks the issuer's published key. The browser
checks the issuer signature even when the site serves the list from its
temporary cache. The verifier never follows a URL
from a credential or a list and never stores scan indexes.

## Threat model and residual risks

| Threat | Defense and residual risk |
| --- | --- |
| Forged issuer, replaced key or injected resolver | Exact, preapproved identifier, key, type and jurisdictional enrollment. Online keys cannot confer registry trust. A dishonest or compromised authority can approve false records. |
| Signature downgrade | An ML-DSA-65 verifier accepts only ML-DSA-65 pins and signatures, including on cache restore. The registry signature protects the issuer list. Each credential retains its own proof algorithm. |
| Malicious mirror, tampering or rollback | Pinned JWS, version floor, atomic publication and local high-water mark. A captured response cannot answer a new challenge. A compromised HTTPS origin can conceal updates or misstate time, even with a nonce. It cannot sign new records using the freshness endpoint. Monitor the actual published hash through an independent channel. The first install and a full storage reset retain only the release floor. |
| Lost or corrupted cache | Inconsistent metadata blocks updates. Recover with a verified release whose minimum version is raised to the latest verified publication before clearing the affected entry and reloading. Browser storage cannot resist full replacement by a local attacker. |
| Wrong clock, suspended tab, offline emergency | Schema 1 uses device time and retains its signed deadlines. Schemas 2 and 3 bound live decisions by the server check and monotonic clock. A compromised browser or coordinated manipulation of both clocks is outside this defense. Revocations can remain unseen between checks and during disconnection. Require a fresh release and synchronization after compromise. |
| Compromised app host or workstation | A hostile app can replace its own pins or UI. Protect releases independently, restrict administrator access, retain independent journal checkpoints, and follow the [rotation and recovery procedure](REGISTRY_ADMIN.md). |
| Scan tracking or copied paper | Public refresh is independent of scanning. An optional DID lookup reveals the requested identifier and timing to its host. Cold browsers can still request ordinary app, OCR or PDF resources. Prepare offline checking before sensitive work. A copied QR and matching subset of fields cannot authenticate an entire sheet. |

The [browser regression](../tests/test_vc_birth_credential.py) uses a
separate temporary deployment, disposable authority, genuine signed example
QR, synthetic print and network guard. It supplies no evidence of physical
print reliability, production governance, or third-party certification.

# Operating a QRed issuer registry

This guide is for independent deployments. QRed.org does not enroll issuers,
publish snapshots or confirm their freshness. To review an external source
in the public app, [add a cheqd accreditation](USER_GUIDE.md#add-a-cheqd-accreditation).

- **Existing registry** — [Continue with the current journal](#continue-an-existing-registry). Skip the setup example.
- **New authority** — [Set up an isolated workstation](#set-up-an-isolated-authority).
- **Lost or compromised authority key** — Stop publishing. Follow [recovery](#loss-or-compromise).

The authority sets issuer policy and controls signing keys. Run the
[CLI](../frontend/scripts/issuerRegistry.mjs) on its workstation. Send
only public snapshots to the host.

The archived release pinned authority `qred`, key `qred-registry-2026-01`, minimum version 1.
The original [pin file](../frontend/src/registry/registry-public-pin.json)
with CRLF line endings has SHA-256
`fe0d282bcf31250c73f9e1e9257ba6348ee1a917f9106b97acc61fbd2fa614df`.
[Account attestations](TRUSTED_ISSUERS.md#bundled-account-issuers) use a separate Ed25519 pin.

The shell examples use this function from `frontend/`.

```sh
issuer_registry() { node scripts/issuerRegistry.mjs "$@"; }
```

## Restricted browser release

This optional procedure adds an [Ed25519 proof](TRUSTED_ISSUERS.md#restricted-registry-authentication)
for the same reviewed issuer list. The default restricted distribution
has no registry signing authority. Leave both values null until a dedicated
key and signed release are approved. Never reuse an account, document or
release approval key.

1. Verify the standard ML-DSA-65 release independently. Record its version,
   the SHA-256 of the decoded payload bytes and its authorized issuers.
   Place that exact compact JWS in `frontend/public/registry/issuers.jws`.
2. Build a private evaluation copy with
   `VITE_QRED_CRYPTO_PROFILE=restricted VITE_QRED_REGISTRY_OPERATOR=1 npm --prefix frontend run build`.
   Use a controlled local origin. Prepare offline resources and disconnect.
   Keep the operator build separate from the public installation.
3. With a dedicated disposable key for testing, open **Module details →
   Sign the issuer registry → Review registry payload**. Check the digest,
   version, times and all entries. Selecting the private seed file signs the
   displayed release immediately. The browser verifies the result locally.
4. Choose **Save public pin** and **Save signature**. Compare the public key
   against the separately approved key. Verify that the version floor has
   advanced as required. Place only these reviewed files in
   `frontend/src/restricted/registry-key.json` and
   `frontend/src/restricted/registry-signature.json`. Keep private key files
   outside the repository, build directory and server.
5. Run `npm --prefix frontend test -- src/restricted/registry.test.js` to
   compare the two proofs. Rebuild the verifier without the operator flag.
   Confirm the version and digest offline in **Deployment evidence**.
   Repeat on every registry change. Distribute through a reviewed release
   with rollback protection. A new public key needs independent approval.

## Continue an existing registry

**Do not repeat `keygen` or `init` to update the list.** Keep the journal,
pin, private key and authority ID. Sign only on changes or once for migration.

For routine changes, set `base` to your private working directory and `dir`
to your journal path. Use your existing key path in place of `$base/a.pem`.
[Enroll an issuer](#enroll-and-review-an-issuer) or [update an authorization](#authorization-changes).

### First schema 3 publication

1. Deploy the updated verifier and [freshness route](TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3).
2. Audit the journal. The CLI honors earlier deadlines. Both schema 2 and
   expired schema 1 lists can migrate.
3. Review and sign the migration, optionally with the next authorized change.
4. Verify schema 3 and the next version. Publish with that version as
   the new minimum. Cached verifiers may need an online reload.

QRed's first public list has no credential issuers. Its expiration leaves
current issuer authority unconfirmed. Account attestations and printed
seals are unaffected.

### Existing Windows VeraCrypt volume

1. While online, keep the volume closed. In the reviewed release's
   `frontend/`, run `npm ci` with [the pinned Node version](../.node-version).
2. Enable airplane mode and disconnect Ethernet. Then mount the volume.
3. Find `journal` and `registry-signing-key.pem` in `QRed-Registry`.
   Compare `audit` with your protected checkpoint before reviewing changes.
4. Use your existing paths for [review, validation, signing and export](#enroll-and-review-an-issuer).
   Confirm the next version, schema 3 and expected issuers.
   Copy out only the public JWS for publication.
5. Dismount the volume. Verify the drive is gone before reconnecting.
   Update the encrypted backup and independent checkpoint. Keep the key,
   passphrase, journal and container private.

## Set up an isolated authority

Use a reviewed installation with encrypted storage, a reliable UTC clock
and a private filesystem that supports hard links. Install dependencies
with `npm ci` in `frontend/` using [the pinned Node version](../.node-version).
This version labels its ML-DSA Web Crypto API experimental.

Keep the journal, keys and backups outside checkouts and web roots. The CLI
checks the QRed path and Git ancestors. Restrict the journal directory and
key to the owner on POSIX. Set restrictive ACLs on Windows. Arrange access
controls and independent approvals separately. The CLI provides neither
hardware signing nor administrator authentication.

**New authority only.** This fictional shell example starts in `frontend/`.
`keygen` creates a new **unencrypted** ML-DSA-65 PKCS#8 PEM. Protect it.
Only the public `{kid, jwk}` pin goes to standard output.

```sh
umask 077
set -C
base="$HOME/fictional-registry"
mkdir "$base"
dir="$base/journal"
issuer_registry keygen "$base/a.pem" authority-a > "$base/a-public.json"
issuer_registry init "$dir" fictional-county "$base/a-public.json"
```

`init` accepts an optional starting version (default 1) after the pin file.
Never reuse a published version for the same authority.

## Enroll and review an issuer

Verify independently through authenticated channels.

- Confirm legal authority for each jurisdiction and document type.
- Check domain control and the exact issuer ID.
- Require proof of possession of each P-256 key.
- For a web DID, confirm the assertion method and controller.

Protect the evidence, reviewer names and reasons in a separate case file.
Never journal credentials, photographs or personal documents.

Save the [complete issuer record](TRUSTED_ISSUERS.md#payload-schema) as
`$base/issuer.json`. **Never trust this fictional example in production.**

```json
{
  "id": "did:web:records.example",
  "organization": "Fictional Vital Records Office",
  "domain": "records.example",
  "jurisdiction": "Utopia",
  "credentialTypes": ["BirthCertificateCredential"],
  "effectiveAt": "2026-01-01T00:00:00Z",
  "expiresAt": "2031-01-01T00:00:00Z",
  "state": "active",
  "keys": [{
    "id": "did:web:records.example#one",
    "publicKeyMultibase": "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR",
    "effectiveAt": "2026-01-01T00:00:00Z",
    "expiresAt": "2030-01-01T00:00:00Z"
  }]
}
```

```sh
id=did:web:records.example
issuer_registry add "$dir" "$base/issuer.json"
issuer_registry review "$dir" "$id"
```

Compare the full proposal with the current record and independent evidence.
To approve, replace `REVIEWED_DIGEST` with the review's SHA-256 digest.
It identifies the exact parsed proposal but cannot identify the reviewer.

```sh
issuer_registry approve "$dir" "$id" REVIEWED_DIGEST
issuer_registry validate "$dir"
```

**Before signing**, check the complete candidate, pending IDs, journal head
and next version. The CLI excludes pending proposals. Substitute the actual
version for `1` below. Export to a **new** file.

```sh
issuer_registry sign "$dir" "$base/a.pem"
issuer_registry audit "$dir"
issuer_registry audit "$dir" 1
issuer_registry export "$dir" "$base/release-1.jws"
```

`sign` assigns the next version and UTC time. It verifies the signature
against the selected pin before recording it. `export` requires a new
signature after approved changes or authority rotation.

## Publish and maintain the list

1. Send distributors the verified public pin, authority ID and minimum version
   over an independently authenticated channel. For the example, import `pin` in
   [config.js](../frontend/src/registry/config.js). Set `registryConfig` to
   `{ authority: "fictional-county", minimumVersion: 1, anchors: [pin] }`.
   Update that deployment's release tests with its fingerprint and authority.
2. Keep private files out of CI and assets. For Cloudflare, stage only the
   exported JWS at `frontend/public/registry/issuers.jws` before building
   on a separate host.
3. Block parallel publishers. Compare the journal head immediately before
   deployment. Publish the exact bytes atomically at
   [`/registry/issuers.jws`](TRUSTED_ISSUERS.md#distribution-and-signature)
   on the app's HTTPS origin. Disable caching, redirects and authentication
   on this path. The freshness service needs no signing key.
4. Verify bytes, signature and version independently from a clean client.
   Check propagation, integrity and [freshness](TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3)
   outside the serving region. Test an offline restart.
5. Monitor issuer and key expirations. Sign and publish changes to
   authorization, keys or policy. Publish suspensions and revocations
   promptly. Disconnected clients must synchronize to receive changes.

## Authorization changes

### Changes that require review

Each proposal replaces any pending edit for that issuer. Repeat
[review and approval](#enroll-and-review-an-issuer), validate, sign and publish.

| Action | Procedure |
| --- | --- |
| Replace a record, change types or reinstate a suspended issuer | Run `issuer_registry update "$dir" "$base/issuer.json"` with the full record. Preserve key IDs, material and start dates. Never extend a key’s expiration. Never reactivate retired or revoked keys. |
| Rotate a key | Run `issuer_registry rotate "$dir" "$id" "$id#one" "$base/next-key.json"` with one currently effective active key. The old key remains in the record and expires no later than rotation. |
| Overlap keys | Add a second key with `update`. Retire the first in a later update. |
| Exclude a compromised key | Set its `expiresAt` equal to its original `effectiveAt` in an update. This permanently excludes every signing date for **all aliases across issuers**. Record the reason privately. Use fresh key material. |

Migration gives legacy revoked keys empty intervals. It caps retired keys
at the first approved retirement or earlier expiration.

### Immediate changes

**Issuer revocation is permanent in this journal.** It says nothing about
individual certificate status. Both `issuer_registry suspend "$dir" "$id"` and
`issuer_registry revoke "$dir" "$id"` immediately change the approved state and discard
pending edits. Validate, sign and publish promptly.

## Audit, authority rotation and recovery

### Audit the journal

`audit` replays the journal and prints events and the current head.
Pass a version to inspect its signed payload. Each change creates a
sequential JSON event by exclusive hard link. It records UTC time, local
username, previous digest and SHA-256 checksum. Replay checks the chain,
historical pins, signed versions and approved records. Cost grows with history.

A local writer could rewrite or truncate the journal and recompute hashes.
The CLI has no external transparency log. Archive original JWS files.
Independently preserve each head, version, public pin and policy decision
in immutable storage.

### Rotation within one algorithm

1. Generate a fresh key and ID. Distribute both pins in a reviewed verifier update.
2. Confirm adoption. Run `issuer_registry authority "$dir" "$base/b-public.json"` with the
   new pin. Sign the next version with its PEM and publish.
3. Verify synchronization. Remove the old pin from new builds and raise the
   version floor. Archive the old public pin. Retire or destroy the old
   private key under your custody policy.

### Migrating an ES256 registry

Keep the journal and authority ID. Only legacy operators still using ES256
can rotate to another P-256 key (`issuer_registry keygen KEY.pem KID ES256`).

1. Use `issuer_registry keygen` with a fresh ID for ML-DSA-65.
2. Prepare a verifier with **only reviewed ML-DSA-65 pins**. Set the minimum
   version to the first planned ML-DSA-65 snapshot.
3. Prepare the snapshot with `issuer_registry authority`, `sign` and `export`.
4. Publish verifier and snapshot together. Test synchronization before disconnecting.

A verifier updated first shows trust as unavailable until it receives the
snapshot. Older clients can use cached ES256 lists within their signed
lifetime. Keep historical pins and snapshots for audit. The CLI replays
each event under its original authority and prevents rollback to ES256.
Migration preserves listed credential keys and printed proofs.

### Loss or compromise

Stop publishing. Isolate affected systems and notify distributors.
Compare the last verified history with independent checkpoints.

- **Recoverable journal** — Restore the encrypted journal on clean equipment.
  Reconcile every approval and revocation. Test `audit` before resuming.
- **Lost key with no suspected exposure** — Restore a known-safe key from
  segregated backup.
- **Possible exposure** — Generate a fresh key. Distribute a mandatory
  verifier update excluding the compromised pin with a higher version floor.
  Switch the journal's authority key and issue a fresh snapshot. Offline
  copies may still trust the compromised key. Require the update before use.
- **Unrecoverable journal** — Reauthorize from independently verified records.
  Start above every prior version. Preserve revocations and historical keys.
  If you cannot establish the highest prior version, coordinate a verifier
  release with a new authority ID and new pins.

Rehearse restore and failover regularly.

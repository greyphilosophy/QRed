# Operating a QRed issuer registry

Use the [registry protocol](TRUSTED_ISSUERS.md) and the [local CLI](../frontend/scripts/issuerRegistry.mjs)
on an authority-controlled workstation. The host receives public snapshots.
The authority sets issuer policy, controls signing keys and independently
communicates public pins and version floors to verifier distributors.
QRed's release pins authority `qred`, key `qred-registry-2026-01` and
minimum version 1. The SHA-256 of the original
[public pin file](../frontend/src/registry/registry-public-pin.json),
including its CRLF line endings, is
`fe0d282bcf31250c73f9e1e9257ba6348ee1a917f9106b97acc61fbd2fa614df`.
The [bundled account entry](TRUSTED_ISSUERS.md#bundled-account-issuers)
uses its own Ed25519 pin.

## Continue an existing registry

**Sign on changes only.** New signatures use schema 3. Keep the current
journal, pin, private key and authority name. Do not repeat `keygen` or
`init`. The CLI verifies older signatures with their original deadlines.
An existing schema 2 or expired schema 1 publication can still be audited and followed by a
schema 3 publication. The public QRed version 1 has zero credential issuers.
Letting it expire leaves current credential authority unconfirmed and
does not affect account attestations or printed seals.

For the first transition, deploy the updated verifier and freshness route
first. At the next authorized change (or once to migrate an unchanged
list), review and sign using the existing journal. Verify the new schema
and version and raise the release floor to the first schema 3 version
when publishing. A previously cached verifier may need an online reload.

For an existing Windows VeraCrypt installation:

1. While online, prepare the reviewed new release and its dependencies
   in `frontend` with the pinned Node version. Keep the volume closed.
2. Turn on airplane mode and disconnect Ethernet before mounting the
   existing encrypted volume. Inspect its `QRed-Registry` folder.
   Use its `journal` and `registry-signing-key.pem`. Check `audit`
   against your protected checkpoint, then review any changes.
3. Run `validate`, `sign`, `audit` and `export` as below. Confirm the
   next sequential version, schema 3 and expected issuer list. Copy
   only the new public JWS out of the volume for publication.
4. Dismount the volume and verify that its drive is gone before
   reconnecting. Update the encrypted backup and independent checkpoint.
   Keep the key, passphrase, journal and container private.

## Set up an isolated authority

Use the release pinned in [`.node-version`](../.node-version) and run
`npm ci` in `frontend/`. This Node release labels its ML-DSA Web Crypto
API experimental. Run the CLI on a reviewed installation with encrypted
storage, a reliable UTC clock and a private filesystem with hard links. Keep
the journal, backup media and keys outside every checkout and web root.
The CLI checks the QRed path and Git ancestors and requires owner-only POSIX
permissions on the journal directory and key. Set restrictive ACLs on Windows.
The example shell session uses a fictional authority and a new directory.

```sh
umask 077
set -C
reg() { node scripts/issuerRegistry.mjs "$@"; }
base="$HOME/fictional-registry"
mkdir "$base"
dir="$base/journal"
reg keygen "$base/a.pem" authority-a > "$base/a-public.json"
reg init "$dir" fictional-county "$base/a-public.json"
```

`keygen` exclusively creates an unencrypted ML-DSA-65 PKCS#8 PEM and prints the
public `{kid, jwk}` pin. Protect the PEM as a signing secret. This reference
CLI has no hardware-backed signing or administrator authentication. Operators
must implement access controls and independent approvals outside the CLI.
`init` accepts an optional first version (default 1). Never reuse a sequence
number from a prior publication of the same authority.

## Enroll and review an issuer

Obtain evidence of legal authority for each jurisdiction and document type,
domain control, the exact issuer identifier and proof of possession of each
P-256 key through authenticated independent channels. Confirm the assertion
method and controller for a web DID. Record evidence, reviewer identities and
decision rationale in a protected case file outside the public record. No
credential, photograph or personal document belongs in the journal.

Save a complete issuer object as `$base/issuer.json` according to the protocol.
For example, the following fictional record uses a public example point.
Keep it out of any real trust configuration.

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
reg add "$dir" "$base/issuer.json"
reg review "$dir" "$id"
```

Compare the full proposal with the current record and the independent evidence.
After approving, copy the **digest** from that review into the next command.
The SHA-256 digest binds approval to the exact parsed proposal. A replacement
proposal with different contents requires a new digest. Pending proposals
are excluded from publication. Review is procedural and a digest alone
does not identify the reviewer.

```sh
reg approve "$dir" "$id" REVIEWED_DIGEST
reg validate "$dir"
reg sign "$dir" "$base/a.pem"
reg export "$dir" "$base/release-1.jws"
reg audit "$dir"
reg audit "$dir" 1
```

## Publish and maintain the list

1. Check the complete candidate, pending IDs, journal head and sequence.
   `sign` assigns the next version and UTC issue time. It verifies the JWS
   against the selected authority pin before recording it. `export` writes
   only the latest approved signed result to a **new** file. Approved
   changes and authority rotation require signing again.
2. Deliver the public pin, authority name and minimum accepted version to
   distributors over an independently authenticated channel. For an isolated
   build set `registryConfig` in
   [config.js](../frontend/src/registry/config.js) to
   `{ authority: "fictional-county", minimumVersion: 1, anchors: [pin] }`
   with the operator's independently verified public file imported as `pin`.
   Replace the QRed-specific fingerprint and expected authority in the
   release tests for that deployment. Build on a separate host. Keep
   private files outside CI and asset directories.
3. Publish only the exported bytes at `/registry/issuers.jws` on the app's
   HTTPS origin, for example by staging that single file at
   `frontend/public/registry/issuers.jws` before a Cloudflare build. Use
   atomic releases, no redirects, no authentication and no caching of this
   path. Verify the downloaded bytes, signature and version independently
   from a clean client. Check the [freshness route](TRUSTED_ISSUERS.md#publication-freshness-for-schemas-2-and-3),
   propagation and integrity from outside the serving region. Monitor
   actual issuer and key expirations. Test an offline restart.
4. Repeat signing and publication on authorization, key or policy changes.
   Publish suspensions and revocations promptly. The online freshness
   service never needs the signing key. Block parallel publishers and compare
   the journal head immediately before deployment. A publication cannot
   reach disconnected clients until they synchronize.

## Authorization changes

Each proposal replaces the previous pending proposal for that ID. Review and
approve it again, then validate, sign and publish a new version.

- `reg update "$dir" "$base/issuer.json"` stages a complete replacement,
  including explicit type changes or reinstatement after suspension. Keep
  prior key IDs, material and start times. Key expiration may be shortened.
  A retired or revoked key cannot become active again.
- `reg rotate "$dir" "$id" "$id#one" "$base/next-key.json"` takes one new,
  currently effective active key object. The proposal retains the old key
  as retired and caps its expiration at rotation time. For overlap, first
  add a second key via `update` and later retire the original via `update`.
- For a compromised key, set `expiresAt` equal to its existing `effectiveAt`
  in the update. Review and approve, then inspect `validate` before signing.
  This permanently excludes all signing dates under every alias of that
  public key across issuers. Retain the reason in private case records.
  Use fresh material for the replacement. On migration, the CLI converts
  legacy revoked keys to empty intervals and caps legacy retirements at
  their first approval of retirement or their earlier expiration.
- `reg suspend "$dir" "$id"` and `reg revoke "$dir" "$id"` immediately
  change the approved state and discard pending edits. Publish promptly.
  Issuer revocation is terminal in this journal. It says nothing about the
  revocation status of a particular certificate.

## Audit, authority rotation and recovery

Every change creates an exclusively linked, sequential JSON event with UTC
time, local username, previous digest and SHA-256 checksum. Replay validates
the chain and signed versions against the historical pins and approved
records. `audit` prints events and the current head. Supply a version to
inspect a particular signed payload. Archive original exported JWS files
and independently retain each head, version, public pin and policy decision
in immutable storage. A local writer could truncate or rewrite the journal
and recompute hashes. The CLI provides no external transparency log.
Replay cost grows with history.

**Rotation within one algorithm.** Generate a new key with a new ID and distribute
both public pins in a reviewed verifier update before switching. After
confirming adoption run `reg authority "$dir" "$base/b-public.json"` with
the new pin, sign with the matching new PEM and publish the next version.
Verify synchronization, then remove the old pin from new builds and raise
the version floor. Retain old public pins for archival checks. Retire or
destroy old private keys under the authority's custody policy.

**Migrating an ES256 registry.** Continue the existing journal and authority ID.
Generate a new ML-DSA-65 key with `reg keygen` and a fresh key ID. Prepare a
verifier release containing just the reviewed ML-DSA-65 pins, with its minimum
version set to the first planned ML-DSA-65 snapshot. Prepare the snapshot with
`reg authority`, `sign` and `export` as above. Publish the signed bytes and
verifier together. A client that updates the verifier first shows trust as
unavailable until it obtains the new snapshot. Test a successful synchronization
before disconnecting. Older releases can use their last authenticated ES256
copy within its signed lifetime.

Keep old public pins and signed snapshots for historical audit. The CLI replays
each journal event with its original authority and prevents rotation back to
ES256 after migration. Before cutover, a legacy operator can request another
P-256 key explicitly with `reg keygen KEY.pem KID ES256`. Signature migration
changes neither the credential keys listed in the snapshot nor the proofs
already printed on documents.

**Loss or compromise.** Stop publishing, isolate affected systems, notify
distributors and compare the last verified history against external
checkpoints. Restore the encrypted journal on clean equipment. Reconcile
each approval and revocation and test `audit` before resuming. Restore a
known-safe key from segregated backup only for a loss with no suspected
exposure. Otherwise generate a fresh key and distribute a mandatory app
update excluding the compromised pin, with a higher floor. Switch the
journal's authority key and issue a fresh snapshot. Legacy offline copies
may still trust the compromised key. Require affected users to obtain the
updated verifier before relying on results.

If the journal is unrecoverable, reauthorize from independently verified
records in a new journal with a first version above all prior releases.
Preserve revocations and historical keys. If a trustworthy version ceiling
cannot be established, use a new authority identifier, new pins and a
coordinated verifier release. Rehearse restore and failover regularly.

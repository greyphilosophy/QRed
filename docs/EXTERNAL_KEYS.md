# Optional public key lookup

A decentralized identifier (DID) or a GitHub or GitLab username can tell
a reader where to find a public key. Confirm the identifier through an
independent channel. Anyone can publish a key and print a matching seal.

The [user guide](USER_GUIDE.md#look-up-a-public-key) explains the consent
prompt. The public app uses third-party sources for issuer information.
An online lookup never changes [operator-configured lists](TRUSTED_ISSUERS.md),
account pins or mdoc trust anchors.

## Publish a did:web key

Suppose your organization controls `records.example`. Publish a public DID
document at `https://records.example/.well-known/did.json`. Serve the JSON
directly over HTTPS, without a login or redirect. Allow cross-origin reads
from your verifier's origin, for example with
`Access-Control-Allow-Origin: https://qred.org` for QRed.org.

This example uses a **public test key**. Replace the host and the `x` value
with your own domain and Ed25519 public key before use. The value is the
unpadded Base64URL encoding of the 32 public bytes. Never publish a private
key or seed.

```json
{
  "id": "did:web:records.example",
  "verificationMethod": [{
    "id": "did:web:records.example#signing",
    "controller": "did:web:records.example",
    "type": "JsonWebKey",
    "publicKeyJwk": {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
    }
  }],
  "assertionMethod": ["did:web:records.example#signing"]
}
```

Enter `did:web:records.example#signing` with the matching local private
key when sealing. Replacing the signing key clears the identifier.
Check an exported PDF in a separate browser session
without the key. Verify the named destination and approve the request.
Test refusal, a changed public key and an unavailable server as well.
Keep providing independently authenticated key files for offline users.
Use a stable public identifier shared across documents. A unique path can
identify a document or its recipient.

## GitHub and GitLab signing keys

For local Ed25519 seals, [publish the exported public key](USER_GUIDE.md#publish-an-ed25519-key-on-github-or-gitlab)
as a signing key on a user account. QRed signs `github:Example` or
`gitlab:Example` into the seal if the signer includes that identifier.
For a seal without an identifier, the recipient can supply one manually.
The [identifier syntax](COMPACT_SEALS_V3.md#record-layout) excludes URLs,
repository paths and key fragments.

This is a directory lookup. A match means the named account currently
lists a key that verifies the signature. A username can change hands and
public keys can be copied. Confirm who controls the key independently.
The provider does not authenticate the signer to QRed or attest to the seal.
This option is unavailable for ML-DSA, account attestations, W3C
credentials and mdocs.

## Remembered public keys

[Remember this signing key](USER_GUIDE.md#remember-a-signing-key) is a second,
optional step for a successful native signature checked with an imported key
or a published key. The browser stores up to 64 entries in
`qred.remembered-keys.v1` for this origin. Each contains a canonical public
key, user label, save date and optional provider and host. Paths, account
handles, private keys, responses, documents and signatures are excluded.
Anyone with access to the profile can edit the list. Treat each label as a
personal note. Use the full SHA-256 digest in About to confirm a key independently.

For v3, v6 and v7 the algorithm and eight-byte key ID must select exactly one
candidate. Each page signature must verify with that full key. A selected
file takes priority. A remembered key can also verify a final PDF receipt
only with matching authenticated records. When a key is forgotten, a check
depending on it is recomputed locally. This has no effect on an independently
selected file or the current check’s approved online response.

Online rechecks follow the same consent and address rules as initial requests.
A successful recheck requires the exact saved public key at that destination.
Failure leaves the local evidence in place and never implies a current listing.

## SMART Health Card issuer keys

The [card reader](ARCHITECTURE.md#smart-health-cards) requires a valid key
identifier (`kid`) in the card's protected header. QRed offers an online
lookup only when the local directory has no matching key for that issuer
and `kid`. The exact issuer URL must appear once, with a nonempty set of
keys retrieved in that snapshot and no cached revocation list for that
`kid`. A failed signature never opens a lookup.

QRed appends `/.well-known/jwks.json` to the directory issuer URL and
shows the full destination for approval before making one request under the
[SMART Health Cards specification](https://hl7.org/fhir/uv/smart-health-cards-and-links/cards-specification.html).
The [issuer lookup](../frontend/src/shc/issuerLookup.js) uses the same
[bounded transport](../frontend/src/external/keyTransport.js) as DID lookups.
The issuer may infer a health card check from the request. The card, key
identifier and patient data never accompany it.

The response must contain a single set of up to 64 keys with unique IDs.
The requested key must be an ES256 public signing key on P-256 with a
matching thumbprint. Unsupported extensions, including a revocation list
version that would require a separate request, leave the card unchecked.
The browser verifies the original signature and validity locally. It never
adds this key to the signed directory or the remembered key list.

## How a lookup works

1. Try local verification first. The optional signed [v3/v6/v7 identifier](COMPACT_SEALS_V3.md#record-layout)
   or a recipient-supplied identifier provides a lookup address. The native
   eight-byte key ID alone cannot locate a key source. Account seals and mdocs
   have separate trust mechanisms.
2. [Prepare the request](../frontend/src/external/providers.js) without
   making a network call. Show the recipient the destination and identifier.
   The identifier read from a seal is untrusted when the browser asks for
   permission. A sender could control even a plausible-looking domain.
3. Only after consent, [fetch the public record](../frontend/src/external/lookup.js)
   from that one destination. The browser makes an HTTPS GET with CORS,
   omits credentials and referrer, disables caching and rejects redirects.
   Require HTTP 200, a 10-second timeout, at most 128 KiB of decoded response
   bytes and UTF-8 JSON with unique object fields. No key file, image,
   document signature, OCR text or document hash accompanies the request.
   The server sees network metadata including IP address, request time
   and possibly browser origin. Cancelling cannot retract a sent request.
4. Select [DID assertion keys](../frontend/src/external/assertionKeys.js)
   or [SSH signing keys](../frontend/src/external/sshKeys.js) from the
   response and check the signature in the browser. A failed lookup
   supplies no trust. Do not try another service automatically.
   An unavailable key and a failed signature are distinct outcomes.

### Shared key reference

The [format adapters](../frontend/src/external/keyReference.js) read five
values from existing records. This in-memory reference adds no bytes to
either barcode format.

| Value | Local QRed seal | Supported W3C credential |
| --- | --- | --- |
| Format | `qred` | `w3c` |
| Issuer | DID without its fragment or the full GitHub or GitLab identifier, if present | Exact credential issuer, including any HTTPS path |
| Verification method | Full `issuer_did` when it names a fragment | Proof’s `verificationMethod` |
| Algorithm | Set by the seal version | P-256 for these profiles |
| Fingerprint | Eight-byte `key_id` | Full multibase public key if available |

The [shared resolver](../frontend/src/external/keyResolution.js) derives
the destination and any required method from this reference. A manually
supplied identifier stays separate from the signed data. Only the public address
is needed to retrieve the record. The fingerprint stays on the device.

The resolver checks the approved source, algorithm and any known fingerprint.
For a DID it also checks the controller and the exact method when specified.
It requires a single eligible match. If two methods publish the same key and the record names
neither, QRed leaves the source unconfirmed. Each format checks its own
signature with the full key. An embedded key can be compared with a
published key only after its proof verifies locally.

### Address rules

QRed accepts identifiers for new seals and online lookups only for supported
providers. A [well-formed signed identifier](COMPACT_SEALS_V3.md#record-layout)
for another method still allows offline verification with the signer's
public key. QRed offers no network lookup for that identifier.

The identifier is at most 256 ASCII characters, including any `#fragment`.
The fragment selects one method locally and stays on the device. Each
fragment or web path segment must start with a letter or digit and contain
at most 64 letters, digits, periods, underscores or hyphens.

| Identifier | Request |
| --- | --- |
| `did:web:records.example` | `https://records.example/.well-known/did.json` |
| `did:web:records.example:office:west#key1` | `https://records.example/office/west/did.json` |
| `did:cheqd:mainnet:<id>#key1` | `https://resolver.cheqd.net/1.0/identifiers/did:cheqd:mainnet:<id>` |
| `github:Example` | `https://api.github.com/users/Example/ssh_signing_keys?per_page=100` |
| `gitlab:Example` | `https://gitlab.com/api/v4/users/Example/keys?per_page=100` |

The [web method](https://w3c-ccg.github.io/did-method-web/) uses QRed's
[restricted syntax](TRUSTED_ISSUERS.md#payload-schema) with additional
local hostname exclusions. It contacts the displayed host directly.
Use lowercase DNS names. IP literals, ports and encoded delimiters are
unsupported. Hostname checks cannot guarantee public DNS routing.
The [cheqd resolver](https://docs.cheqd.io/product/advanced/did-resolver)
takes an explicit mainnet DID with a lowercase UUID or Base58 identifier
encoding 16 bytes. QRed reads the returned `didDocument` and rejects resolver
errors and deactivated records. The browser relies on the HTTPS response
and does not independently validate ledger consensus.
QRed needs no subscription or API key for these reads. Providers can
limit or refuse requests.

### cheqd accreditations

[Choose a source](USER_GUIDE.md#add-a-cheqd-accreditation) independently of
the document. Requests go only to `https://resolver.cheqd.net/1.0/identifiers/`.
Each read uses the [lookup limits](#address-rules) and requires browser CORS access.

- **Find accreditations** requests the mainnet DID. QRed offers that DID’s
  [linked resources](https://docs.cheqd.io/product/studio/did-linked-resources/understanding-dlrs/technical-composition)
  of type `VerifiableAccreditationToAttest` without a listed successor.
  Names and version metadata are resolver hints. Selecting one makes no request.
- **Check accreditation** requests the accreditor DID and one resource.
  Use `did:cheqd:mainnet:<id>/resources/<uuid>` or
  `did:cheqd:mainnet:<id>?resourceName=<name>&resourceType=VerifiableAccreditationToAttest`.
  A UUID identifies a specific version. A name uses 1–128 ASCII letters,
  digits or `._~-`. A resolver URL with the exact prefix above also works.
- QRed verifies a direct [accreditation to attest](https://docs.cheqd.io/product/studio/trust-registries/set-up/issue-accreditation).
  It accepts a compact EdDSA JWT, a JSON string, a `jwt` field or a
  `JwtProof2020` wrapper. Only signed claims count. The issuer must match
  the resource owner. Select one Ed25519 authentication method controlled
  by that DID per the [cheqd trust model](https://docs.cheqd.io/product/studio/trust-registries/dtc/tao-to-ti), using the full `kid` when present. Require a different mainnet
  subject, a start time, an unexpired grant and nonempty `accreditedFor`
  entries with `schemaId` and `types`. Show any signed subject name and
  jurisdiction limit. Do not resolve schemas, status links or parent records.
- **Save with issuer keys** requests the subject DID separately. The resolver
  supplies the issuer’s public assertion methods. The accreditor signs the
  subject identifier and scope. The local label, key lookup and save time
  are separate evidence. Replacing a saved copy requires the same accreditor
  key and subject and cannot roll back the signed start time.
- Storage is local to the browser profile. It holds up to 64 records and
  1,048,576 JSON code units. Each JWT is at most 65,536 characters. QRed
  rechecks the signed record against its saved key and validates key formats
  before offline use. A checksum detects accidental edits. Local storage
  can be changed by someone with profile access. Confirm the fingerprint independently. Only use a trusted device.

A document must verify against a matching key. QRed can compare an exact
credential type and claimed signing date to the grant. A native QRed seal
has no W3C grant scope. The verifier cannot establish a current trust chain,
schema compliance, jurisdiction, revocation status or the legal identity
of the signer from this evidence. Check again manually for changes.

### Key and proof checks

For [GitHub](https://docs.github.com/en/rest/users/ssh-signing-keys),
query only the public SSH signing keys endpoint. For
[GitLab](https://docs.gitlab.com/api/user_keys/), filter the public keys
to entries with `usage_type` of `signing` or `auth_and_signing`.
Exclude expired and revoked keys. Request up to 100 entries from the
chosen account. Reject a full page or any indication of another page.
Never follow pagination links. Only standard `ssh-ed25519` keys qualify. Compare the eight-byte
key ID locally and require exactly one eligible match. Verify the QRed
signature using the full Ed25519 public key.

For document signatures, require an active DID document with the requested DID and an active method
controlled by the same DID. Accept a method embedded in
[`assertionMethod`](https://www.w3.org/TR/did-core/#assertion) or referenced
there by full ID or local fragment. A key listed only for authentication
does not qualify. Limit each list and the total number of method
definitions to 64.
Never follow service endpoints, remote contexts or additional key URLs.

| Key | Accepted representation | Use |
| --- | --- | --- |
| Ed25519 | Multikey, Ed25519VerificationKey2020, Ed25519VerificationKey2018 or OKP JWK | Native v3 |
| ML-DSA-44 | AKP JWK with `alg` set to `ML-DSA-44` and `pub` encoding the 1,312-byte public key | Native v7 |
| ML-DSA-65 | AKP JWK with `alg` set to `ML-DSA-65` and `pub` encoding the 1,952-byte public key | Native v6 |
| P-256 | Multikey or EC JWK | Supported W3C proofs |

JWK methods use `JsonWebKey` or `JsonWebKey2020`. For ML-DSA, copy just the
unpadded Base64URL text after the [public key prefix](COMPACT_SEALS_V3.md#local-key-files)
into `pub`. Keep the private seed secret. Native seals require the
record's algorithm, exactly one matching key ID and a valid signature
under the full key. Success establishes a match with the key published
by that source.
Key rotation or removal can prevent verification of older documents.
A match alone does not establish the key's history or ownership.

For W3C birth and license credentials, a missing method must identify the
issuer DID and a specific fragment. A supported HTTPS birth issuer can map
to the corresponding `did:web` host and path. A birth credential whose
embedded `did:key` already verified can instead check whether that exact
key appears under the claimed issuer. License credentials whose issuer is
itself a `did:key` have no domain or cheqd address to contact. Existing
issuer, method or key matches in the signed list take precedence, including
suspensions and exclusions. Failed proofs do not trigger a lookup. Only a
valid proof opens the signed fields for review.

## Add another provider

For a source that returns DID documents, add one entry to `providers` in
[providers.js](../frontend/src/external/providers.js).

| Field | Contract |
| --- | --- |
| `provider` | Unique name shown to the reader |
| `method` | Identifier prefix shown in the input hints |
| `address(did)` | Accept only this provider’s identifier grammar. Return a direct HTTPS URL or `null`. Do no I/O. |
| `document(body)` | Extract the DID document from the parsed response. Reject errors and deactivated records. |

Keep consent, network requests, key parsing and local proof verification in
the shared modules. A new key format or credential profile requires separate
review. Reject ambiguous identifiers and overlapping provider grammars.

Extend the [provider tests](../frontend/src/external/lookup.test.js) and
[shared resolution tests](../frontend/src/external/keyResolution.test.js).
Check a fictional identifier end to end with a mocked network response and
a real signature. Cover refusal, wrong controller, incompatible keys,
malformed responses and late results after clearing. Update the disclosure
for each new destination and explain exactly which identifier it receives.

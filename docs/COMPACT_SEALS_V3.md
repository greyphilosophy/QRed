# Compact local seals and signing keys

The signing key determines the local record version. Ed25519 remains the
default. Both ML-DSA options use pure ML-DSA with an empty context.
ML-DSA-44 targets security category 2 and ML-DSA-65 targets category 3.
See [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), Tables 1 and 2,
for security categories and sizes.
Signatures protect authenticity and integrity. The page contents remain readable.

| Record | Algorithm | Raw public key | Full signature | Chunk | Copyable prefix |
| --- | --- | ---: | ---: | --- | --- |
| `QRS3` | Ed25519 | 32 bytes | 64 bytes | `QRC3` | `QRED3:` |
| `QRS6` | ML-DSA-65 | 1,952 bytes | 3,309 bytes | `QRC6` | `QRED6:` |
| `QRS7` | ML-DSA-44 | 1,312 bytes | 2,420 bytes | `QRC7` | `QRED7:` |
| `QRS8` | FALCON-MRM-1024 (experimental) | 1,793 bytes | 2,479 bytes | `QRC8` | `QRED8:` |
| `QRS9` | FALCON-MRM-512 (experimental) | 897 bytes | 1,251 bytes | `QRC9` | `QRED9:` |
| `QRSA` | ECDSA-P256 | 65 bytes | 64 bytes | `QRCA` | `QREDA:` |
| `QRSB` | Ethereum EIP-712 | recovered, 20-byte address stored | 65 bytes | `QRCB` | `QREDB:` |

A local key-file seal carries the complete signature and an eight-byte key ID.
The verifier needs the full matching public key separately and never retries
with another algorithm. Confirm the key or its [optional lookup identifier](EXTERNAL_KEYS.md)
independently. The short key ID helps select a key without establishing
ownership. Local seals carry no freeform issuer name. Their timestamp comes from
the signing device's clock and has no independent certification. [Account attestations](ACCOUNT_ATTESTATION.md)
use their own v4 authority keys. The [issuer registry](TRUSTED_ISSUERS.md)
uses separate keys and does not authorize local document signers.

## Ethereum wallet seals

Version `B` is a PDF-only profile for regular secp256k1 accounts in the
ordinary build. It uses [EIP-712](https://eips.ethereum.org/EIPS/eip-712)
and `eth_signTypedData_v4`. Use these exact type declarations, with the
fields in the order shown.

```text
EIP712Domain(string name,string version,uint256 chainId)
QRedDocument(string purpose,address signer,string sealedAt,uint256 originalPages,bytes32 documentRoot)
QRedFinalPDF(string purpose,address signer,string sealedAt,uint256 originalPages,bytes32 documentRoot,uint256 finalPages,uint256 pdfBytes,bytes32 pdfSha256,bytes32 pageRecords)
```

Use `QRed Document Seal`, `1` and the positive chain ID for the domain.
`signer` is the full nonzero address. Format `sealedAt` as the UTC
JavaScript `toISOString()` of the seal timestamp, including milliseconds.
The first signature uses purpose `Seal QRed document pages`. The second
uses `Sign the finished QRed PDF` and the same signer, time, original
count and root. Its extra fields come from the [file receipt](FINAL_PDF_RECEIPTS.md#canonical-encoding).
No account lookup, contract call, transaction, key export or online
verification is required. Neither address nor chain ID identifies the owner.

For each original page, hash these bytes with SHA-256 in order.

1. UTF-8 `QRed wallet page vB` and one zero byte.
2. One-based page number as two big-endian bytes.
3. One byte, 1 for binary evidence or 0 for text.
4. The uncompressed page body.

Use the existing document Merkle tree. For each parent hash the UTF-8
concatenation of the two lowercase SHA-256 hex strings with SHA-256.
Duplicate an unpaired last node. The single leaf is the one-page root.
All pages carry the same `QRedDocument` signature. Immediately before that
signature place the 20 address bytes, eight-byte big-endian chain ID
(1 through 2^53 − 1), then one raw 32-byte sibling per level, leaf first.
Derive direction from the zero-based index and check duplicated siblings
and the root. Identifier and hint flags are forbidden. Derive the eight-byte
key ID from SHA-256 of the address bytes.

Both signatures encode big-endian `r` and low `s` (32 bytes each) then
parity 0 or 1. Convert wallet responses 27 and 28 to 0 and 1 on input.
Verify the EIP-712 Keccak-256 digest with the recovered public key.
Compare the last 20 bytes of Keccak-256 of the uncompressed key without
the format byte to the full signed address. Check the proof on each
page independently. Report collection completeness separately.

For record IDs and the receipt commitment, append the two-byte one-based
page number to the shared signature. Encode these 67 bytes with unpadded
Base64URL after `S-`. For a single QR or bundle entry display `H-` and
the lowercase hex SHA-256 of the same 67 bytes. Multipage overhead is
150 + 32 × ceil(log2(originalPages)) bytes per record before chunking.

## ECDSA-P256

The vA profile uses ECDSA on P-256 with SHA-256. The version character
is uppercase ASCII `A`. The corresponding PDF receipt mode is 10. This is
a classical option for local signing. It has the same QR capacity as v3.
It uses no identifier, online lookup, hint packing or message recovery.
Validated-provider builds and isolated evaluations disable this option.

Use the [Web Crypto ECDSA](https://www.w3.org/TR/WebCryptoAPI/#ecdsa)
signature format with 32-byte unsigned big-endian r and s components.
Write the low-S form and reject higher S values. The browser imports the
signing key as a non-extractable handle for the signing operation. QRed
keeps the editable key in the form until the signer clears it. The
[implementation](../frontend/src/p256Signing.js) uses the browser for
ECDSA and the pinned P-256 library for public derivation and normalization.

<a id="experimental-falcon-mrm-1024"></a>

## Experimental FALCON-MRM-1024 and FALCON-MRM-512

Use disposable keys and test documents only. These local v8 and v9 profiles follow
[the FALCON-MRM proposal](https://eprint.iacr.org/2026/420). It has no NIST
approval, FIPS validation, independent security audit or guarantee of constant
time in JavaScript. The Falcon parameter set alone cannot establish a security
category for QRed. Document roots and PDF receipts still use SHA-256.
Use a new key exclusively for this format. The ordinary build uses a
[patched Falcon sampler](../frontend/patches/README.md#experimental-falcon-message-recovery)
and requires a separately supplied or remembered public key. Validated-provider
builds and isolated evaluations disable this option.

The [implementation](../frontend/src/falconMrm.js) uses the following conventions.
The header and hash domains follow
[ForgedPQ.jl](https://github.com/OnionBryan/ForgedPQ.jl/blob/main/src/falcon/falcon_mrm.jl).
QRed defines its own envelope and padding. Compatibility of the underlying
Falcon keys does not imply compatibility of the message recovery signatures.

| Parameter | v8 | v9 |
| --- | ---: | ---: |
| Degree n | 1,024 | 512 |
| C1 length | 38 | 19 |
| Salt length | 24 | 15 |
| Encoded M1 digits | 962 | 478 |
| M1 capacity | 1,633 bytes | 811 bytes |
| Padded length | 13,067 bits | 6,492 bits |
| 163-bit blocks | 80 | 39 |
| 27-bit blocks | 1 | 5 |
| Header | `0x7a` | `0x79` |
| Bytes per polynomial | 1,239 | 625 |
| Maximum squared norm | 70,265,242 | 34,034,726 |

1. Choose the encoding first. Fill M1 with the initial bytes of the encoded
   body up to the capacity above. Let M2 be the UTF-8 domain
   `QRed signed document v8` or `QRed signed document v9`, a zero byte, the
   exact 17 or 53 metadata bytes
   from flags through the last field, and the remaining suffix. Compression
   flags are authenticated. Only the suffix follows the signature on the wire.
   This provides no confidentiality. Anyone with the public key can recover
   M1 and the suffix can be read directly.
2. Read M1 most significant bit first. Append a one bit and zeros to reach
   the padded length. Convert each 163-bit block to twelve digits in base
   12,289 and each remaining 27-bit block to two digits. Store the least
   significant digit first. Prepend the fresh uniform salt digits to obtain
   X of length n minus the C1 length.
3. Compute C1 = H1(X, M2) and form the n-digit Falcon target
   C = C1 || (X + H2(C1) mod 12,289). Both hashes use SHAKE256 with the ASCII
   prefix `ForgedPQ FALCON-MRM H1` or `ForgedPQ FALCON-MRM H2`, then the
   vector packed as 14-bit big-endian digits with zero bits on the right
   to complete a byte. Append M2 only for H1. For each output digit take
   a big-endian 16-bit word, discard values ≥ 61,445 and reduce modulo 12,289.
4. Sample a short Falcon pair for C. Write the profile header, then compressed
   s1 and s2, each zero-padded to the specified polynomial length. On a norm or length rejection
   draw a fresh salt and fresh sampler randomness. Stop after 64 attempts.
   Verify the recovered bytes before releasing a signature.
5. Check the header, lengths, canonical Falcon encodings, zero padding and
   the squared norm bound. Reconstruct C = s1 + s2 · h modulo 12,289 and
   x^n + 1. Recover X by subtracting H2(C1), then require H1(X, M2) = C1.
   Reject out-of-range blocks or missing or misaligned padding. Require a
   nonempty M1 for pages. A nonempty suffix requires a full M1.
   Join M1 and the suffix before bounded decompression and evidence parsing.
   Withhold content when the key is missing or verification fails.
   [PDF receipts](FINAL_PDF_RECEIPTS.md) use a separate domain and empty M1.

Each new key uses 48 fresh browser random bytes. Optional movement affects
only the first 32 bytes. Each attempt draws 64-byte buffers for the salt
using the same rejection rule (at most eight buffers) and another 48 bytes
for the hedged sampler. A randomness failure stops signing. No provider or
algorithm fallback is allowed. Verification uses only public inputs.

## Browser ML-DSA providers

The [provider selection code](../frontend/src/mlDsa.js) checks Web Crypto
capabilities separately for generation, signing and verification. Key files,
signed bytes, page signatures and final PDF receipts work across providers.
QRed saves a new private key as a 32-byte seed. Web Crypto imports that
seed as a non-extractable signing key and derives the public key locally.
QRed releases the signing handle after the job and clears temporary seed
buffers. This cannot erase the original file, its text or copies managed by
the browser.

The default policy (`auto`) uses the bundled `@noble/post-quantum` implementation
when a required operation is missing or the browser cannot advertise support.
A failed operation or rejected signature ends that attempt. Both paths also
apply to [issuer registry verification](TRUSTED_ISSUERS.md) offline.

### Randomness and failures

By default native ML-DSA key generation uses the browser’s internal generator.
For Ed25519 in the ordinary app and for either ML-DSA profile with optional
movement, QRed requests a fresh 32-byte seed via `crypto.getRandomValues`.
The bundled ML-DSA implementation requests a new 32-byte value from that API
for each key seed and each randomized signature, including every page
and the final receipt. QRed clears its temporary buffers and keeps no
randomness reserve. A missing source, exception, unexpected return buffer
or all-zero result stops that request. These checks catch specific
failures and cannot establish how much entropy a source provides.

With **Add movement (optional)**, the pad hashes only deliberate input
inside the control. SHA-256 starts with a version label and algorithm,
then receives each event time and relative position. Keyboard activation
contributes timing with zero coordinates. QRed finalizes the digest before
drawing the seed, XORs the two 32-byte values, rejects an all-zero result
and derives the public key through the import path. It stores no gesture
history and sends no samples or digest. It clears working buffers after
use and discards the pad state on cancellation or changing algorithms.
The isolated evaluation omits this option.

[SP 800-90B](https://doi.org/10.6028/NIST.SP.800-90B) section 2.2.1 describes
mouse movement as a possible non-physical noise source. Timing and positions
may be predictable or observable. We assign **zero bits** of required
entropy to the pad. The [paired gesture study](BROWSER_CRYPTO.md#paired-gesture-study)
estimates repeatability under specific assumptions. It cannot establish
a minimum for QRed users or compensate for a compromised device.

An imported seed supports public-key derivation without new randomness.
A normal ML-DSA signing operation still requires a working source. Signing never
falls back to deterministic mode. Verification and issuer-list authentication
use public inputs. The [isolated experiment](BROWSER_CRYPTO.md#ml-dsa-entropy-experiment)
checks those operations separately.

### Require a validated ML-DSA provider

From `frontend/`, build with
`VITE_QRED_ML_DSA_POLICY=validated-only npm run build`. Deploy the resulting
app and standalone verifier together. Replace older offline copies and check
for the ML-DSA restriction notice on both pages. Any explicit value other
than `auto` blocks ML-DSA in this release. A key file, seal or URL cannot
change the policy.

**This release has no approved browser provider.** The strict build blocks ML-DSA key
generation, derivation, signing, verification and registry authentication,
including cached snapshots. This restriction also applies when the signer adds
movement. Ed25519 generation, import, signing, verification and account
sealing remain available under their ordinary security assumptions.
It does not establish FIPS 140-3 validation for QRed. Before enabling a
provider, document the module certificate and security policy, the covered
browser build and operating environment, and how the deployment enforces
approved mode for each service, including imported keys. Web Crypto
availability alone provides no such evidence. See the
[NIST CMVP guidance](https://csrc.nist.gov/projects/cryptographic-module-validation-program/faqs).

## Local key files

QRed key files contain one key each. The reader limits files to 4 KiB
and trims surrounding whitespace and a leading BOM. Ed25519 retains the
existing Base64 or Base64URL representation of a raw 32-byte private seed
or public key, with optional padding. A separate [SSH public key export](USER_GUIDE.md#publish-an-ed25519-key-on-github-or-gitlab)
wraps the same 32 public bytes for publication. QRed uses the raw key
bytes for its key ID and signature verification.

For ML-DSA, ECDSA-P256 and FALCON-MRM the exact prefix is followed immediately by canonical unpadded
Base64URL. Keep each algorithm label intact.
Generate a new pair to change algorithms. Several profiles use 32-byte secrets, so
removing or changing a private key prefix can select a different algorithm.

| Export | Prefix | Encoded material |
| --- | --- | --- |
| `qred-ml-dsa-44-private-key.txt` | `QRed-ML-DSA-44-private:` | 32-byte seed |
| `qred-ml-dsa-44-public-key.txt` | `QRed-ML-DSA-44-public:` | 1,312-byte public key |
| `qred-ml-dsa-65-private-key.txt` | `QRed-ML-DSA-65-private:` | 32-byte seed |
| `qred-ml-dsa-65-public-key.txt` | `QRed-ML-DSA-65-public:` | 1,952-byte public key |
| `qred-falcon-mrm-1024-private-key.txt` | `QRed-FALCON-MRM-1024-private:` | 48-byte QRed seed or 2,305-byte imported secret key |
| `qred-falcon-mrm-1024-public-key.txt` | `QRed-FALCON-MRM-1024-public:` | 1,793-byte public key |
| `qred-falcon-mrm-512-private-key.txt` | `QRed-FALCON-MRM-512-private:` | 1,281-byte secret key |
| `qred-falcon-mrm-512-public-key.txt` | `QRed-FALCON-MRM-512-public:` | 897-byte public key |
| `qred-ecdsa-p256-private-key.txt` | `QRed-ECDSA-P256-private:` | 32-byte scalar |
| `qred-ecdsa-p256-public-key.txt` | `QRed-ECDSA-P256-public:` | 65-byte uncompressed point |

[External key files](USER_GUIDE.md#bring-your-own-key) also use the 4 KiB
limit. For binary Falcon keys use the round-three Falcon serialization
with header 0x59 or 0x5a for the secret and 0x09 or 0x0a for the public key
(512 and 1024 respectively). Check exact size, role, canonical decoding and
the private basis. New v9 keys use a fresh 48-byte random seed internally
and save the encoded secret. An unmarked seed cannot select v9.

P-256 accepts one unencrypted PKCS#8 private or SPKI public PEM block.
Check the curve and derive the public point from the scalar before signing.
Use the uncompressed point for the key ID. No key bytes leave the device.

Keep private exports secret. A recognized QRed filename must agree with
the algorithm and key type. When verifying, QRed derives the public key only
for recognized private export names. It treats other files as public keys
and never retries a failed public key as a private seed.

## Record layout

The seal payload is a binary record. Integers are unsigned, big endian.

| Field | Bytes | Meaning |
| --- | ---: | --- |
| Magic/version | 4 | ASCII `QRS3`, `QRS6`, `QRS7`, `QRS8`, `QRS9`, `QRSA` or `QRSB` |
| Flags | 1 | Bits 0–6 select gzip, PDF, multipage PDF, zlib, binary page evidence, public key identifier and losslessly packed ML-DSA hints respectively. Bit 6 is valid only for v6/v7. Reject other bits and combined gzip and zlib |
| Timestamp | 8 | Unix milliseconds; must be representable as a JavaScript date |
| Key ID | 8 | First eight bytes of SHA-256 of the raw public key, excluding any text prefix. For vB use the address bytes |
| Page index, if multipage | 2 | Zero based |
| Page count, if multipage | 2 | 2–65,535; index must be below count |
| Document root, if multipage | 32 | Full SHA-256 Merkle root |
| Identifier length, if bit 5 | 1 | Number of identifier bytes minus one |
| Public key identifier, if bit 5 | 1–256 | ASCII DID including any method fragment, or a GitHub or GitLab identifier for v3 only |
| Wallet fields, only vB | 28 + 32 per tree level | [Address, chain ID and proof](#ethereum-wallet-seals) |
| Signature | 64, 65, 3,309, 2,420, 2,479 or 1,251 (packed: 3,291 or 2,387) | Raw signature, or losslessly packed ML-DSA signature if bit 6 is set |
| Content | Remaining | UTF-8 text or binary page evidence, optionally one complete zlib/gzip stream. For v8 and v9, the encoded suffix, possibly empty |

Outside vB, without an identifier, a text-only or single-page PDF record has 21 bytes of metadata
and framing plus its signature before the content. Multipage context adds
36 bytes per page. Single-page PDFs imply index zero and count one.
For vB the signed leaf includes position and type. Other formats use the hash of the uncompressed page body as their single-page root.
Readers compute page hashes directly from the body. Human-readable integrity
labels are never prepended to the document content.

Bit 5 (`0x20`) adds a length byte and a signed identifier immediately before
the signature, adding up to 257 bytes per page. Reject the flag on account
records (v4) and versions 8, 9, A and B. A missing identifier leaves the original bytes unchanged.

Encode the exact ASCII spelling without whitespace, escaping or normalization.
The entire identifier is at most 256 bytes. The field retains the internal
name `issuer_did` for both kinds of identifier.

Versions 3, 6 and 7 accept `did:<method>:<segment>[:<segment>…][#fragment]`.
Use one or more lowercase letters or digits for the method. Start each
segment and any fragment with a letter or digit. Subsequent characters can
be letters, digits, periods, underscores or hyphens. Limit the fragment
to 64 characters.

Version 3 alone also accepts GitHub and GitLab usernames. Use a lowercase
prefix, preserve username case and omit fragments.

- `github:<username>` accepts 1–39 ASCII letters or digits with single
  interior hyphens. The limit includes the hyphens.
- `gitlab:<username>` accepts 2–249 ASCII characters. Use letters or digits
  with single interior periods, underscores or hyphens. Reject all-numeric
  names and names ending in `.git` or `.atom` in any case.

Readers preserve these bytes and can verify signatures offline even for
unknown methods. QRed applies additional [provider rules](EXTERNAL_KEYS.md#address-rules)
when creating a seal or planning a lookup. Readers must obtain permission
before sending a network request.

PDF extraction, text canonicalization, and form checks are unchanged. When bit 4
is set, the uncompressed content is a [binary page body](PAGE_REFERENCES.md). The
signature and page hash cover all of its bytes. Bit 4 is signed and requires the
PDF flag. The PDF Merkle construction hashes uncompressed page bodies (canonical
text for a legacy text-only page) as leaves and hashes concatenated lowercase
hexadecimal child hashes at each parent; an unmatched final child is duplicated. Page count and index are signed
explicitly, including for identical pages. A root is a signed document
fingerprint; scanning one page does not independently recompute the entire
multipage document or establish a Merkle inclusion proof.

## Lossless ML-DSA hint packing

QRS6 and QRS7 support two representations. With bit 6 clear, read the
standard signature. With bit 6 set, keep the challenge and response bytes
unchanged (3,248 and 2,336 bytes respectively) and decode the FIPS 204
hint field from a fixed-width unsigned big-endian integer.

| Version | Positions | Maximum weight | Raw hints | Packed hints |
| --- | ---: | ---: | ---: | ---: |
| v6 | 1,536 | 55 | 61 bytes | 43 bytes |
| v7 | 1,024 | 80 | 84 bytes | 51 bytes |

Number positions as 256 times the polynomial index plus the coefficient index.
For ascending positions p1 through pw, rank the subset as the sum of C(n,j)
for 0 <= j < w, plus the sum of C(pi,i) for 1 <= i <= w (C(a,b)=0 when a<b).
Reject ranks at or above the sum of C(n,j) for 0 <= j <= maximum weight.
Unrank by weight and colexicographic order, then reconstruct the FIPS 204
sorted per-polynomial indices, zero padding and cumulative counts exactly.
The maximum ranks need 338 bits for v6 and 401 bits for v7. Every valid
hint set fits, saving 18 or 33 bytes regardless of the key. The planner
budgets the smaller field only when the entire range fits. The writer sets
bit 6 only after a smaller encoding reconstructs the exact signature.
Otherwise it carries the full signature. Malformed hint counts, ordering
or padding are errors. The reader rejects invalid packed ranks without
trying a second interpretation. Signature verification and record identity
use the full standard bytes. Bit 6 stays outside the signed message.
Key files and final PDF receipts keep their existing formats.

## Signed message

For v3, v6, v7 and vA, sign the concatenation of these bytes with the selected algorithm.

1. The UTF-8 domain `QRed signed document v3` (Ed25519),
   `QRed signed document v6` (ML-DSA-65), `QRed signed document v7`
   (ML-DSA-44) or `QRed signed document vA` (ECDSA-P256), followed by one zero byte.
2. The flags **with bits 0, 3 and 6 cleared**, timestamp, key ID and conditional
   multipage fields (17 or 53 bytes), followed by the identifier length byte
   and the identifier itself if bit 5 is set.
3. The complete uncompressed content: canonical UTF-8 text, or the binary page
   body when bit 4 is set.

For these four versions, the domain fixes the protocol version and algorithm. Compression and chunk
boundaries may change without changing the signature. The timestamp, key ID,
PDF context, page position/count, document root, public key identifier and recovered text cannot.
The signature and hashes are stored as bytes, without Base64/hex expansion.

## Appended seal sheets

New appendices use [compressed document bundles](DOCUMENT_BUNDLES_V5.md).
Existing per-page seal sheets remain readable as follows.

A per-page sheet carrier uses lowercase ASCII `q` as its first byte.
Recognized tags are `qRS3`, `qRC3`, `qRS4`, `qRC4`, `qRC6`, `qRS7`, `qRC7`, `qRS8`, `qRC8`, `qRS9`, `qRC9`, `qRSA` and `qRCA`.
Restore uppercase `Q` before interpreting the original record or comparing
duplicate chunks. The placement hint occupies no additional bytes and conveys no trust.
All digest, signature, and page membership checks use the ordinary records.
Earlier readers need an update to recognize these carriers.

The sheet photo supplies seals only. For a physical copy, the recipient selects
the authenticated page number and photographs that original. In a combined
PDF the reader uses the original page index to obtain the comparison image.

## Multiple QRs for one page

A footer or watermark carries up to four codes on an original page. Explicit
seal-sheet layouts can paginate additional chunks within the transport limits.
The signature, page text, recorded OCR misreadings and required line boxes
determine the number of codes. Optional visual detail uses the remaining
capacity. A multipart watermark uses four pieces. Collect all of them.

The table gives the maximum **encoded content bytes** for a single-page
record without an identifier at QR version 40-L. With lossless hint packing, ML-DSA-44 saves 904 signature
bytes per page compared with ML-DSA-65. Each code in a multipart set
includes a 40-byte chunk header. These are transport limits. Placement and
optical recovery may require more codes or an appended sheet.

| Record | Effective overhead | One QR | Two QRs | Four QRs |
| --- | ---: | ---: | ---: | ---: |
| v3 Ed25519 | 85 | 2,868 | 5,741 | 11,567 |
| v6 ML-DSA-65 packed | 3,312 | Cannot fit | 2,514 | 8,340 |
| v6 ML-DSA-65 full | 3,330 | Cannot fit | 2,496 | 8,322 |
| v7 ML-DSA-44 packed | 2,408 | 545 | 3,418 | 9,244 |
| v7 ML-DSA-44 full | 2,441 | 512 | 3,385 | 9,211 |
| v8 FALCON-MRM-1024 | 867 | 2,086 | 4,959 | 10,785 |
| v9 FALCON-MRM-512 | 461 | 2,492 | 5,365 | 11,191 |
| vA ECDSA-P256 | 85 | 2,868 | 5,741 | 11,567 |
| vB Ethereum wallet | 114 | 2,839 | 5,712 | 11,538 |

A single-page v9 record occupies 1,272 bytes through the first 811 encoded
body bytes. Each additional byte adds one byte to the record.

A single-page v8 record occupies 2,500 bytes up to 1,633 encoded body bytes.
Each additional byte adds one byte to the record. For example, 2,048 encoded
bytes take 2,915 bytes on the wire, leaving 38 bytes at version 40-L.

Subtract 36 bytes per record for multipage PDFs. For vB also subtract
32 bytes per level of the Merkle tree. For a public key identifier,
subtract one byte plus the length of the identifier. These deductions
apply once per page, regardless of the number of chunks.

First construct the complete record above. If it exceeds the maximum
QR byte payload (2,953 bytes at version 40-L), split that record into raw byte chunks.
Every chunk has this header:

| Field | Bytes | Meaning |
| --- | ---: | --- |
| Magic/version | 4 | ASCII `QRC3` for `QRS3`, `QRC6` for `QRS6`, `QRC7` for `QRS7`, `QRC8` for `QRS8`, `QRC9` for `QRS9`, `QRCA` for `QRSA` or `QRCB` for `QRSB` |
| Set digest | 32 | SHA-256 of the complete encoded record |
| Chunk index | 2 | Zero based |
| Chunk count | 2 | 2–4,096; index must be below count |
| Data | Remaining | Nonempty slice of the record |

The header is **40 bytes per QR**. Page metadata and the signature appear only
once in the reassembled record, not in every QR. The digest distinguishes
iterations, keys, page positions, and encoding choices. Missing chunks return
`INCOMPLETE`; mixed sets/counts and conflicting duplicates are rejected. Scan
order is irrelevant; identical repeated scans are harmless. Check the digest
before interpreting or decompressing the reconstructed record, then verify its
signature with the selected trusted key. A matching set digest alone is never
authentication.

Except for [vB](#ethereum-wallet-seals), QRed uses `S-` plus the complete unpadded Base64URL signature as the
internal record ID for deduplication and exact PDF verification. A single
v3 QR uses that same ID for display. A single v7, v8, v9 or vA QR uses `H-` followed by
the lowercase hexadecimal SHA-256 digest of the raw signature for display.
Multipart IDs come from the set digest. These IDs add no bytes to the seal.

## QR size, recovery, and copyable strings

Use the minimum QR count allowed by the layout. Balance chunks if all
codes can fit below version 40; otherwise retain the greedy split and its smaller
last code. Each code chooses its smallest fitting version, then the strongest
error correction fitting that grid. Printed dimensions remain unchanged.
The QR mask is selected using the complete message data and error-correction
codewords. Image downscaling uses an antialiasing filter so printed modules do
not disappear through point sampling.

Each payload QR uses one ordinary byte segment containing the binary record or
chunk, without a URL or Base64 expansion. Its header is 12 bits for versions 1–9
and 20 bits for versions 10–40. A zero terminator, byte alignment and alternating
`0xEC`/`0x11` padding follow the message as usual. No data is stored after the
terminator. Maximum message capacity is **2,953 bytes at version 40-L**, eight
more than the retired padding format. At that version, M/Q/H capacities are
2,331/1,663/1,273 bytes. Chunk headers count toward those limits.

The verifier reads the decoder's standard `binaryData` message. Erasure recovery
parses the byte-mode header and declared length from corrected codewords; it
never searches beyond a terminator. Rectangular page watermarks retain the same
layout and optical recovery. Navigation uses a separate `https://qred.org/` QR on the first page: required in
its footer when using footer seals, or placed on its watermark when it fits.
Every sealed page retains the “Verify at QRED.ORG” text.

Copyable strings use the prefix in the record table above, for example
`https://qred.org/#QRED7:<Base64URL-of-binary-payload>`. A custom bootstrap
URL changes only the copyable link. Image recovery returns the canonical
default link. Bare strings starting with `QRED3:`, `QRED6:`, `QRED7:`, `QRED8:`, `QRED9:` or `QREDA:` also
work. Base64URL must be canonical and unpadded. The prefix, chunk version
and reassembled record version must agree.

## Bounds, compression, and compatibility

Canonical text is limited to 8 MiB per page. Compressed input is limited to that
size plus 64 KiB. Enforce decompression output bounds while streaming, validate
the zlib Adler-32 or gzip CRC32/length, and reject malformed UTF-8, framing, flags, or indices.
The largest full record is the compressed limit plus 121 bytes for v3,
3,366 bytes for v6 or 2,477 bytes for v7, plus up to 257 bytes for the
optional identifier. For v8, v9 and vA the maximum is the compressed limit plus 903, 497
or 121 bytes respectively. For vB add at most 662 bytes.
Automatic encoding compares plaintext and zlib by QR count, then actual binary
payload bytes; plaintext wins a tie. Zlib adds 6 container bytes once per page,
12 fewer than gzip's 18 bytes. The native browser compressor chooses the level.
If zlib compression fails, automatic encoding tries gzip; if neither is available,
it uses plaintext. Explicit compression requests fail clearly when unavailable.
Compression and signature verification stay local. Key discovery can use
an optional network request.

For the original text-only invoice example (before optional evidence), gzip
produced a 403-byte record (85 record-header bytes + 318 compressed bytes).
Using the same DEFLATE body with zlib reduces the record to 391 bytes. QR headers,
terminator, padding and error correction are additional. Byte savings need not
reduce the QR version.

Deploy the stamper and every verifier route together, and refresh offline copies.
Readers predating the public key identifier flag reject records that include it,
even in QRED5 bundles. Readers that accept only DIDs reject v3 records
with GitHub or GitLab identifiers. Earlier records without the flag still verify.
Readers need support for each local record version even inside QRED5 bundles.
An older reader that supports ML-DSA-65 still needs an update for ML-DSA-44.
Readers predating lossless hint packing reject bit 6, including inside QRED5
bundles. Let the browser install the updated verifier online before going
offline. It caches verification resources automatically on install and update.
The updated verifier also reads previous full-size ML-DSA seals.
QR images from the retired post-terminator padding format are intentionally
unsupported and must be re-sealed. Existing v3/v4 copyable strings can still be verified or re-encoded in ordinary
byte-mode QRs. Current verifiers still
accept gzip/plaintext v3 and v4 records; older verifier builds reject the zlib
flag and must be refreshed, including saved offline copies. The page-evidence
flag similarly requires refreshing all verifier routes and offline copies; older
clients reject it rather than treating binary image data as text. Older QRED1/QRG1 seals
are intentionally unsupported and must be re-sealed; no legacy verification
path remains. Unknown QR content can still be displayed without being verified.

## Verification coverage

Both browser verifiers use the [Go verification caller](BROWSER_CRYPTO.md#restricted-session-in-the-app)
by default for v3 and v4 Ed25519 signatures, including records in v5
bundles. SHA-256 checks cover multipart records, key identifiers,
account commitments, page hashes and exact PDF receipts. A matched
Ed25519 receipt also requires the ordered page hashes to reproduce the
signed document root. This does not change the wire format.

The [offline evaluation](BROWSER_CRYPTO.md#single-file-offline-verifier)
limits its checks to public Ed25519 and SHA-256 services. It accepts existing
v3 records and v5 bundles containing v3 records without changing their format.
The [managed review](BROWSER_CRYPTO.md#managed-browser-review) also checks
the physical PDF page count, v3 receipt and ordered root of the recovered
signed pages. It accepts at most 64 final pages.

An independent [test decoder](../frontend/src/testSupport/falconReference.js)
checks message recovery for v8 and v9 pages and receipts using Node SHAKE256 and
direct polynomial multiplication. Node independently verifies Ed25519, ECDSA-P256,
ML-DSA-44 and ML-DSA-65 signatures.
The suites cover timestamp/key/context/text tampering, replacement zlib/gzip
streams, malformed headers, Unicode/BOM recovery,
missing/duplicate/mixed chunks, forged grouping digests, identical PDF pages,
capacity boundaries, saved-PDF recovery at 200/300 dpi, camera damage correction,
all verifier routes, and workflows with network access blocked.

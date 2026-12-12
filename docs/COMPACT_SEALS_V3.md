# Compact local seals v3 and v6

The signing key determines the local record version. Ed25519 remains the
default. Version 6 uses pure ML-DSA-65 with an empty context as specified in
[NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), including the key
and signature sizes in Table 2. The signature protects authenticity and
integrity. The page contents remain readable.

| Record | Algorithm | Raw public key | Signature | Chunk | Copyable prefix |
| --- | --- | ---: | ---: | --- | --- |
| `QRS3` | Ed25519 | 32 bytes | 64 bytes | `QRC3` | `QRED3:` |
| `QRS6` | ML-DSA-65 | 1,952 bytes | 3,309 bytes | `QRC6` | `QRED6:` |

The verifier requires the record's algorithm and a matching public key.
It never retries with another algorithm. Confirm the key or its
[optional lookup identifier](EXTERNAL_KEYS.md) independently. The short
key ID helps select a key without establishing ownership. Local seals carry no issuer
name. Their timestamp comes from the signing device's clock and has no
independent certification. [Account attestations](ACCOUNT_ATTESTATION.md)
use their own v4 authority keys. The [issuer registry](TRUSTED_ISSUERS.md)
uses separate keys and does not authorize local document signers.

## Local key files

A QRed export is a text file with one key. The reader limits files to 4 KiB
and trims surrounding whitespace and a leading BOM. Ed25519 retains the
existing Base64 or Base64URL representation of a raw 32-byte private seed
or public key, with optional padding.

For ML-DSA-65 the exact prefix is followed immediately by canonical unpadded
Base64URL. The private file contains the seed used to generate the key pair.

| Export | Prefix | Encoded material |
| --- | --- | --- |
| `qred-ml-dsa-65-private-key.txt` | `QRed-ML-DSA-65-private:` | 32-byte seed |
| `qred-ml-dsa-65-public-key.txt` | `QRed-ML-DSA-65-public:` | 1,952-byte public key |

Keep private exports secret. A recognized QRed filename must agree with
the algorithm and key type. When verifying, QRed derives the public key only
for recognized private export names. It treats other files as public keys
and never retries a failed public key as a private seed.

## Record layout

The seal payload is a binary record. Integers are unsigned, big endian.

| Field | Bytes | Meaning |
| --- | ---: | --- |
| Magic/version | 4 | ASCII `QRS3` or `QRS6` |
| Flags | 1 | Bits 0–5 select gzip, PDF, multipage PDF, zlib, binary page evidence and issuer DID respectively. Reject other bits and combined gzip and zlib |
| Timestamp | 8 | Unix milliseconds; must be representable as a JavaScript date |
| Key ID | 8 | First eight bytes of SHA-256 of the raw public key, excluding any text prefix |
| Page index, if multipage | 2 | Zero based |
| Page count, if multipage | 2 | 2–65,535; index must be below count |
| Document root, if multipage | 32 | Full SHA-256 Merkle root |
| Identifier length, if bit 5 | 1 | Number of identifier bytes minus one |
| Issuer DID, if bit 5 | 1–256 | Canonical ASCII identifier including any method fragment |
| Signature | 64 or 3,309 | Raw signature for the record version |
| Content | Remaining | UTF-8 text or binary page evidence, optionally one complete zlib/gzip stream |

Without a DID, a text-only or single-page PDF record has 85 bytes (v3) or 3,330 bytes (v6)
before its content. Multipage context adds 36 bytes, giving 121 or 3,366 bytes
per page respectively. Single-page PDFs imply index zero and count one.
The hash of the uncompressed page body serves as their document root.
Readers compute page hashes directly from the body. Human-readable integrity
labels are never prepended to the document content.

Bit 5 (`0x20`) adds a length byte and a signed identifier immediately before
the signature, adding up to 257 bytes per page. Reject the flag on account
records (v4). A missing identifier leaves the original bytes unchanged.

Encode the exact ASCII spelling of `did:<method>:<segment>[:<segment>…][#fragment]`
without whitespace, escaping or normalization. The method contains one or
more lowercase letters or digits. Each segment and the optional fragment
starts with a letter or digit and may continue with letters, digits, periods,
underscores or hyphens. The fragment is at most 64 characters. The entire
identifier is at most 256 bytes.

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

## Signed message

Sign the concatenation of these bytes with the selected algorithm.

1. UTF-8 `QRed signed document v3` for Ed25519 or `QRed signed document v6`
   for ML-DSA-65, followed by one zero byte.
2. The flags **with bits 0 and 3 cleared**, timestamp, key ID and conditional
   multipage fields (17 or 53 bytes), followed by the identifier length byte
   and the identifier itself if bit 5 is set.
3. The complete uncompressed content: canonical UTF-8 text, or the binary page
   body when bit 4 is set.

The domain fixes the protocol version and algorithm. Compression and chunk
boundaries may change without changing the signature. The timestamp, key ID,
PDF context, page position/count, document root, issuer DID and recovered text cannot.
The signature and hashes are stored as bytes, without Base64/hex expansion.

## Appended seal sheets

New appendices use [compressed document bundles](DOCUMENT_BUNDLES_V5.md).
Existing per-page seal sheets remain readable as follows.

A per-page sheet carrier uses lowercase ASCII `q` as its first byte.
Recognized tags are `qRS3`, `qRC3`, `qRS4`, `qRC4` and `qRC6`. Restore
uppercase `Q` before interpreting the original record or comparing duplicate
chunks. The placement hint occupies no additional bytes and conveys no trust.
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
capacity. Even the smallest v6 record requires at least two chunks. A
multipart watermark uses four pieces. Collect all of them.

First construct the complete record above. If it exceeds the maximum
QR byte payload (2,953 bytes at version 40-L), split that record into raw byte chunks.
Every chunk has this header:

| Field | Bytes | Meaning |
| --- | ---: | --- |
| Magic/version | 4 | ASCII `QRC3` for `QRS3`, `QRC6` for `QRS6` |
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

Single-QR records need no stored grouping ID. Their displayed/collection ID is
derived from the existing signature. Multipart IDs come from the set digest.
Neither is an additional signed document-ID field.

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

Copyable strings use `https://qred.org/#QRED3:<Base64URL-of-binary-payload>`
or `https://qred.org/#QRED6:<Base64URL-of-binary-payload>`. A custom bootstrap
URL changes only the copyable link. Image recovery returns the canonical
default link. Bare strings starting with the corresponding `QRED3:` or
`QRED6:` also work. Base64URL must be canonical and unpadded. The prefix,
chunk version and reassembled record version must agree.

## Bounds, compression, and compatibility

Canonical text is limited to 8 MiB per page. Compressed input is limited to that
size plus 64 KiB. Enforce decompression output bounds while streaming, validate
the zlib Adler-32 or gzip CRC32/length, and reject malformed UTF-8, framing, flags, or indices.
The largest full record is the compressed limit plus 121 bytes for v3 or
3,366 bytes for v6, plus up to 257 bytes for the optional identifier.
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
Readers predating the issuer DID flag reject records that include it, even
in QRED5 bundles. Earlier v3 or v6 records without the flag still verify.
Older verifiers cannot authenticate v6, including v6 records inside QRED5 bundles.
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

Tests include independent Node Ed25519 verification, timestamp/key/context/text
tampering, replacement zlib/gzip streams, malformed headers, Unicode/BOM recovery,
missing/duplicate/mixed chunks, forged grouping digests, identical PDF pages,
capacity boundaries, saved-PDF recovery at 200/300 dpi, camera damage correction,
all verifier routes, and workflows with network access blocked.

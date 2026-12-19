# NAPHSIS Digital Issuance Framework compatibility

**Assessment date 15 December 2026. Birth barcode update 18 December 2026.** On a prepared device, QRed can check
a W3C birth certificate QR and the issuer-signed contents of an ISO mdoc.
Operators can distribute W3C issuer authorizations in a signed registry and
install mdoc issuing-authority certificates in the verifier release.
The included Universal Verify mobile license authorities grant no vital records authority.
QRed's bundled account attestation entry grants no vital records authority.
QRed.org does not administer issuer enrollment or publish a W3C trust list.
A reviewer can consult an [external cheqd accreditation](EXTERNAL_KEYS.md#cheqd-accreditations).
Its signed claims cannot establish current authority to issue vital records.
An independent NAPHSIS deployment would install its own authority key. This assessment
establishes no NAPHSIS endorsement, certification, service commitment or
production readiness.

The [official RFI/BPS](https://www.naphsis.org/request-for-information/)
describes a proposed ecosystem. The [main document, pp. 4–5](https://edge.growthzonecms.com/sites/2304/2026/12/DI-RFI-BPS-1.pdf#page=4)
assigns participation policy and the trusted site to NAPHSIS. Each jurisdiction
retains responsibility for issuance and individual credential status. A
verifier needs evidence for both. A valid signature and a current issuer
authorization can still accompany a recalled certificate or altered print.

## Governance and portability

[Appendix A, pp. 4–6](https://edge.growthzonecms.com/sites/2304/2026/12/Appendix-A-Technical-Response.pdf#page=4)
asks how third parties can consume, audit and operate the registry.

| Question | Current capability | Work before adoption |
| --- | --- | --- |
| Who approves an issuer? | An independent authority can review records locally, approve explicit credential types, rotate keys and suspend or revoke authorization. The signed record binds an exact identifier to a domain, jurisdiction, organization, dates and public keys. | NAPHSIS would define eligibility, verify statutory authority and key possession out of band, approve changes under separation of duties, publish versioned policy and handle appeals. A domain alone grants no issuance rights. |
| Who signs the list? | The authority can hold the registry key separately from the app host, sign a versioned ML-DSA-65 JWS (ES256 for legacy deployments) and give the host only public files. Verifiers pin authority keys and a minimum version independently. | Establish hardware custody, key ceremonies, authenticated distribution of pins, emergency replacement and independent retention of historical snapshots, policy and administrative evidence. A local journal alone cannot prove completeness to outsiders. |
| Can vendors change? | A static HTTPS GET of `/registry/issuers.jws` supplies the full list. [Schema, validation and administration](TRUSTED_ISSUERS.md) describe the QRed-specific JSON payload and signature. A verifier can implement those rules independently. No public verification database is required. | Supply independent conformance vectors, integration assistance, a sandbox and migration rehearsal. Transfer signed history and public configuration, preserve version floors and compare both hosts before cutover. Keep private keys under authority control. Software reuse remains subject to the [license](../LICENSE). |
| How current is an offline result? | A configured app checks on startup and periodically, independently of scans. Schemas 2 and 3 separate event-driven offline signing from an HTTPS nonce and digest check. A successful check lasts up to one hour in that tab. A cold offline restart can show an issuer match for the claimed signing date and the last recorded check. It cannot establish current authorization. | Offline clients cannot know the latest published version. Set policy for trusted publication services, independent monitoring, clock integrity, browser storage loss, emergency updates and acceptable exposure between publications. |

### Registry and verifier boundaries

For Appendix A registry questions 6–8, the authority sends its pin through
the verifier release process. The public host receives only the signed list.
Solid arrows show current data flow. Dashed arrows show proposed adapters.

```mermaid
flowchart TD
  Authority["Registry authority"] -->|Public pin| Release["Verifier release"]
  Authority -->|Signed list| Host["Static host"]
  Host -->|Scheduled download| Sync["Verify signature and version"]
  Release --> Sync
  Host -->|Publication challenge| Time["Confirm published hash and time"]
  Time --> Policy
  Sync --> Cache["Local issuer records"]
  Cache -->|Web DID keys| Proof["W3C proof check"]
  Scan["QR and page pixels"] --> Proof
  Scan --> OCR["Independent OCR"]
  Cache --> Policy["Issuer authorization"]
  Proof --> Policy
  Proof -->|Signed fields| Compare["Compare visible fields"]
  OCR --> Compare
  Policy --> Review["Local review"]
  Compare --> Review
  File["Saved mdoc"] --> Mdoc["Issuer signature and element digests"]
  Wallet["Mobile license wallet"] --> Mdoc
  Wallet --> Device["Device and session check"]
  Device --> Review
  Release -->|Scoped IACA pins| Mdoc
  Paper["Optional separate page"] --> OCR
  Mdoc -->|Disclosed printable fields| Compare
  Mdoc --> Review
  Status["Signed status lists"] --> Check["Check signed index locally"]
  Proof --> Check
  Check --> Review
```

## Credential interoperability

[Attachment C](https://edge.growthzonecms.com/sites/2304/2026/12/Attachment-C-Technical-Requirements.pdf)
and [Attachment D](https://edge.growthzonecms.com/sites/2304/2026/12/Attachment-D-RFI-BPS-for-Digital-Issuance-Framework_Attachment-D_Additional-Operational-Requirements_11.19.26.pdf)
describe the target profile and operational recommendations.
[Attachment E, page 2](https://edge.growthzonecms.com/sites/2304/2026/12/Attachment-E-W3C-Printed-Verifiable-Barcode-Requirements.pdf#page=2)
references Vital Records `v1rc4`. QRed bundles that context alongside
`v1rc1` for offline verification. The v1rc4 reader can compare a signed
certificate number, registration date, certification date and sex. It
keeps sex and gender separate. Tests use fictional v1rc4 data. A pilot
still needs independently issued barcodes and physical print tests.

| Area | Assessment |
| --- | --- |
| Identifiers (C pp. 1, 7–8) | QRed supports a constrained `did:web` profile including government `.gov` names. It uses approved public keys from the signed snapshot. With explicit consent, [optional lookup](EXTERNAL_KEYS.md) can retrieve a public signing key via did:web or cheqd. This supplies no authority to issue vital records. A NAPHSIS deployment would need to enforce its government-domain profile and validate DID documents, controllers and assertion methods during enrollment and rotation. General DID 1.1 resolution is outside this implementation. Existing HTTPS issuer and `did:key` support remains available. |
| Data and transport (C pp. 1–5, D pp. 1–4) | The [reader](ARCHITECTURE.md#birth-certificate-qr) checks VC Data Model v2 contexts and a pinned vital-records vocabulary subset using VC1-R, Base45 and CBOR-LD registry 1. It reads that signed payload from QR or PDF417 using the camera, images and PDFs. Support for the [W3C license PDF417 profile](ARCHITECTURE.md#w3c-pdf417-barcodes) is separate. The [birth record mapping](#birth-record-field-mapping) adds all 24 items and both indicators through an optional QRed extension. Remaining gaps include agreed exchange terms, independent issuer testing and biometric payloads. NAPHSIS would need to host its vocabulary, downloadable verifier and issuance barcode software. D recommends a `.us` verifier site, distinct from jurisdictional `.gov` identifiers. |
| Proof and disclosure (C pp. 5–8) | The reader checks one P-256 `ecdsa-rdfc-2019` assertion. The registry authority signs snapshots separately using ML-DSA-65 or legacy ES256. Neither implements selective disclosure. [Question 20](https://edge.growthzonecms.com/sites/2304/2026/12/RFI-Questions-121826.pdf) corrects the Attachment C table to `ecdsa-sd-2023`. Support for that suite remains separate from the printed barcode proof. [W3C §3.6](https://www.w3.org/TR/vc-di-ecdsa/#ecdsa-sd-2023) describes `ecdsa-sd-2023`. |
| Lifecycle and wallets (C pp. 2–5, D p. 1) | No wallet is required to read paper. VCALM, OAuth-protected lifecycle APIs, OpenID4VCI, general OpenID4VP requests, multi-wallet interoperability testing and system-to-system verification APIs remain outside the reader. |
| Recalls (C p. 7, D pp. 1–2) | [Cached W3C lists](TRUSTED_ISSUERS.md#w3c-credential-status) support individual revocation, suspension and notice of a newer version. The jurisdiction must publish compatible signed lists and agree how its amendments and recalls map to each purpose. Missing or stale evidence leaves status unknown. A refresh alone does not revoke the original. |

### Birth record field mapping

Attachment D, pages 3–4 describes 24 record items and two additional
indicators. The following mapping is a QRed proposal. NAPHSIS has not
approved this extension. [Questions 72, 76 and 79](https://edge.growthzonecms.com/sites/2304/2026/12/RFI-Questions-121826.pdf)
leave recall policy, unavailable information and the printed subset open.
Only include data appropriate for the intended disclosure.

Use the [existing birth proof and framing](ARCHITECTURE.md#birth-certificate-qr).
For the extended profile, use this exact ordered `@context` array.

```json
[
  "https://www.w3.org/ns/credentials/v2",
  "https://w3id.org/vital-records/v1rc4",
  "https://qred.org/contexts/birth-record-v1.jsonld"
]
```

The [extension](../frontend/src/vc/birthRecordContext.json) leaves both
published contexts unchanged. The table uses `record` for the
`BirthCertificate` credential subject, `child` for `record.newborn`,
and `parent` for an entry in `child.parent`. Asterisks identify terms
supplied by the extension.

| Item | Signed path | Meaning |
| --- | --- | --- |
| 1 | `record.certificateNumber` | Text, including leading zeros |
| 2 | `record.issuingState`* | Issuing jurisdiction, independent of birthplace and issuer trust |
| 3 | `child.birthPlace.addressLocality`, `county`*, `addressRegion` | City, county and state together count as one item |
| 4 | `child.birthDate` | UTC timestamp, compare the date portion |
| 5 | `child.sex` | Keep a separate optional `gender` value |
| 6–9 | `child.givenName`, `additionalName`, `familyName`, `nameSuffix`* | First, middle, last and suffix |
| 10–11 | `parent.parentLabel`* | Printed label for each signed position |
| 12, 18 | `parent.familyName` | Current surname |
| 13, 19 | `parent.birthSurname`* | Surname at birth |
| 14, 20 | `parent.maidenName`* | Maiden surname |
| 15, 21 | `parent.givenName` | First name |
| 16, 22 | `parent.additionalName` | Middle name or names |
| 17, 23 | `parent.birthPlace` | City, county*, state or country in a `PostalAddress`. Count each parent's place once |
| 24 | `record.registrationDate` | UTC registration or filing timestamp, distinct from certification and issuance |
| Flags | `record.deceased`*, `record.amended`* | Independent JSON booleans, outside the 24 items |

Each supplied parent in the extended profile needs a unique signed
`parentNumber`* string, `"1"` or `"2"`, and at least one reviewable value.
The type can be `Mother`, `Father` or the extension's neutral `Parent`.
Use `PostalAddress` objects for birthplaces. A combined `name` or
`namePriorToMarriage` remains a separate field. It cannot supply inferred
name parts. Standard v1rc4 can carry structured names and parental
birthplaces without the extension, with no assumed parent numbers.

The reader accepts partial disclosures. The displayed count measures
the presence of signed items. It excludes both indicators, combined names,
gender and certification dates. It does not establish completeness under
a jurisdiction's rules. Omit unavailable claims. For indicators, only
literal `true` and `false` become Yes and No. Omission remains unknown.
The reader compares labelled Yes and No values independently and sends
unclear print to review. It cannot infer later amendments or death from
a static barcode. Revocation and suspension require separate signed lists.

See the [fictional complete record](../frontend/src/vc/testSupport/birthRecord.js).
Use a new context version for incompatible changes. Before adoption, agree
on mappings and disclosure rules with each issuer and cross-test signed
samples and printed documents. The existing 4,296-character barcode limit
still applies. Actual capacity depends on the values and error correction.

### Can the printed barcode include a biometric image?

Yes, as an extension. The proposed pilot excludes biometric images. The W3C birth
certificate profile that QRed reads has no biometric field. The W3C driver's
license PDF417 profile lets the issuer select which of 22 AAMVA fields the
signature covers. A portrait is outside that set.

Attachment D (p. 2) describes a biometric that the **requestor** may
voluntarily provide. For a birth certificate, the requestor may be a different
person from the child. To support Barcode Question 5 in Appendix A, the issuer
and verifier would need to agree on an image encoding and a credential field
that binds the image to the identified requestor under the issuer's signature.
They would also need to demonstrate that the complete signed credential fits
the chosen barcode and scans reliably from paper at the intended print size.
Anyone able to read that printed barcode could copy the embedded image.

QRed already checks a disclosed portrait in an [ISO mdoc](ARCHITECTURE.md#iso-mdoc)
against the issuer-signed digest and shows its byte count. Displaying it for
human comparison would require a review UI change. Automated comparison with
a selfie and liveness detection would each require implementation and testing.

### ISO mdoc (Appendix A pp. 4–5)

The [mdoc reader](ARCHITECTURE.md#iso-mdoc)
verifies issuer signatures, validity dates and individually disclosed elements
from a saved credential. A deployment can scope its issuing authority
certificates to document types and namespaces. These certificates travel with
the verifier release. The signed registry has no mdoc trust records. A file import
cannot establish holder possession. A recipient can pair the credential with
a page photo or PDF and compare disclosed printable fields through the same
local review interface as a W3C barcode. An agreement describes only the
fields compared and cannot establish a link between the two records.

For mobile licenses, QRed supports an OpenID4VP age claim and an experimental
[QR and Bluetooth check](ARCHITECTURE.md#nearby-mobile-license) for selected
fields. NFC and vital record presentations from wallets remain outside this
profile. A NAPHSIS deployment still needs an agreed vital-records document type and namespace, birth-field semantics across formats,
a certificate lifecycle policy and interoperability testing with issuers.

## Privacy and operational security

[Attachment A, Policies rows 2–13](https://edge.growthzonecms.com/sites/2304/2026/12/Attachment-A_Privacy-Requirements-Copy.xlsx)
covers disclosure, tracking, holder control and access. Appendix A p. 5 also
asks what leaves the verifier.

| Data | Destination, purpose and retention |
| --- | --- |
| Documents, camera frames, QR contents, OCR, signed fields and review decisions | The birth reader processes these on device in the active session. It sends no scan report. Operator-configured list updates are independent of scans. Finish & clear releases session state. Users control original files and any saved copies. Browser or OS copies may remain. |
| Optional public key lookup | With consent, the displayed did:web host or cheqd resolver sees the requested identifier or path, IP address and time. A unique path may identify the document. Ordinary lookup results last for one check. Saving a cheqd accreditation separately keeps the public record, keys, dates and local label in this browser until removed. Evaluate the destination’s logging policy before use. |
| Public app resources and signed registry | Offline resources and an operator-configured snapshot can persist in browser storage. Clearing site data removes cached trust and local version history. Reprepare before relying on offline checks. |
| Ordinary connection metadata | App delivery and operator-configured registry GETs can expose IP, timing and requested public paths to infrastructure operators. Hosts must specify retention, access and deletion policies. The freshness request carries a new random challenge. Neither registry request contains credential identifiers or a status index. |

Paper can be checked without handing over a holder's device. A reusable QR
still exposes its full contents and can be correlated across verifiers.
Holder-controlled disclosure, unlinkable presentations, purpose and retention
notices, correction and deletion procedures, equitable paper access and
lawful limits on remote recall require further work by issuers and relying parties.

[Attachment B, Policies rows 2–12](https://edge.growthzonecms.com/sites/2304/2026/12/Attachment-B_Security-Requirements-Copy.xlsx)
covers issuance platform controls. Each signed offline verifier release
includes an automatically generated [CycloneDX SBOM](DEPLOYMENT.md#release-sbom).
Its scope is the downloadable app. The following remain deployment gaps.

- Define identity proofing under jurisdiction policy. Integrate non-exportable
  keys in FIPS 140-3 Level 3 hardware and hardware-backed administrator login.
  A local file signer provides no such assurance.
- Retain encrypted, immutable, non-linkable audit metadata. Restrict SIEM
  inputs in line with relying-party policy. Preserve the absence of private
  verification telemetry. Establish breach reporting deadlines and escalation.
- Complete coverage of embedded code and inventory the deployed infrastructure.
  Provide recurring vulnerability scans, cloud configuration
  monitoring, immutable backups, annual adversarial exercises and independent
  penetration tests. Plan a versioned post-quantum transition with measured
  QR capacity, device costs and downgrade protections. Current P-256
  verification offers no post-quantum security.

**Hosting and recovery (Appendix A p. 6).** An authority can run an isolated
static deployment or mirror signed files on Cloudflare. Public caching and
offline use help during outages. Operating a 24/7 service still requires an
approved SLA, staffing, dependency ownership, maintenance windows, release
compatibility tests, outage notices, a status page and metrics for availability
and publication lag. Define recovery time and recovery point objectives for
the registry and credential status separately. Rehearse failover and restoration
from protected history, verify the latest signed version against an independent
checkpoint and test offline clients reconnecting. Record dates, owners, observed
recovery times, data loss and corrective actions. No measured recovery targets,
failover results or security attestations accompany this implementation.

# QRed architecture and authoritative references

This is a contributor-oriented map of the **current** implementation. It is not a replacement for the linked byte-level format documents.

## Core workflows

### Seal a PDF

`PdfSealForm.jsx` → `pdfClientSeal.js` → `pdf/readPdfText.js` and `pdf/sourceOcr.js` → signed page-body evidence (including OCR baseline where supported) → `qredSealer.js` / `sealFormat.js` → `pdf/renderSealedPdf.js` → the saved, sealed PDF.

The browser loads `pdf/pdfTools.js` on the first PDF operation or during explicit offline preparation. Its static imports include the PDF reader, source OCR adapter and watermark renderer. An open tab can reuse that code across a deployment. PDF.js workers, fonts and OCR model files remain separate resources. The OCR worker starts only when needed.

`SealPageEditor.jsx` edits page overrides separately from the document layout. `pdf/editorPreview.js` renders local previews and suggests empty squares. `pdf/pageLayouts.js` resolves each page's options before evidence planning and placement. `pdf/prepareEvidence.js` can reuse compatible page evidence in memory for the same file. Each retry rebuilds the document root and signs again. `pdf/manualSeal.js` places and checks a single code at the requested position. Page-specific layout failures return to the editor before final-file signing or download.

Text and graphics are not interchangeable: source OCR can capture visible lettering in graphics that PDF text extraction alone misses. A generated seal must survive the actual rendered-pixel readability check or use a documented fallback. QRed markings intentionally inserted during sealing must not be treated as additions or allowed to hide original text.

`pdf/sourceOcr.js` owns the OCR worker and PDF raster lifecycle. `pdf/sourceReadings.js` reconciles independently recognized words with native PDF text and geometry using pure functions. The PDF reader imports that reconciliation directly; its existing export from `sourceOcr.js` remains available.

Account and private-key sealing share `pdf/sealingCompletion.js` for the final download and confirmation message. Authorization, cancellation and active-request checks stay with the calling workflow.

`pdf/sealingAttempt.js` owns the active attempt's request and phase (`idle`, `authenticating`, `sealing`, or `cancelling`). `PdfSealForm.jsx` reads the same snapshot for its controls that asynchronous callbacks use to check the current phase. Provider clicks reserve the request immediately and defer the visible phase change until native link navigation can run. Cancellation retains ownership and the busy state until the operation settles.

`pdf/usePreparedAccountSeal.js` owns background PDF preparation and provider sessions, including progress, errors, expiry refresh, retry and cleanup. Refresh prepares the current layout before creating new sessions. Cleanup releases unused sessions while the active attestation workflow retains its selected session. Preparation pauses during layout editing and after an attempt settles until the user restarts it or changes the document, layout or sealing method. Native provider-link activation and active sealing remain in the form.

`useSigningKeys.js` owns the form's in-memory key values, derivation, generation, import/export, replacement confirmation and status. `signingKeys.js` provides the underlying cryptographic and file-format operations. The form retains key-field rendering and validates the key pair again when sealing.

### Verify a saved PDF or photographed paper

`QrScanner.jsx` and `verifier/scanPdf.js` → `qr/photoScanClient.js` / `qr/decodePhoto.js` / `qr/pageAlignedScan.js` → `sealCollection.js` / `qredVerifier.js` → authenticated reference → `verifier/photoOcr.js` / `verifier/photoReading.js` / `verifier/reviewFindings.js` → human review only when needed.

A matching exact saved PDF may use the authenticated receipt path described in [FINAL_PDF_RECEIPTS.md](FINAL_PDF_RECEIPTS.md) without OCR review. An altered copy cannot inherit that fast-path result. Physical prints are compared to fresh original-pixel OCR; a valid signature only authenticates the reference, not the photographed ink.

`qr/cameraCaptureCoordinator.js` owns each mounted scanner's live worker, still-photo attempts, pending captures, retained pixels and shutdown. `qr/cameraSession.js` controls camera hardware; `QrScanner.jsx` handles rendering, focus and the page guide. Scan budgets and decoding algorithms remain in the existing worker and decoder modules.

`verifier/useSelectedPhotoScan.js` owns selected-photo decoding and scanning, progress, cancellation and temporary canvas cleanup. Attempts are invalidated when the document session or PDF source changes; switching views retains pending work. `SealVerification.jsx` retains file-input handling, PDF routing, activity, disclosures and focus.

`verifier/photoCaptionRecovery.js` performs the caption-recovery stage: original-pixel crops, recognition, coordinate mapping and confirmed word replacements. `verifier/photoTextRecovery.js` coordinates bounded text retries, including crop recognition, coordinate mapping and replacement evidence. Its deadline and consumed pixel count carry forward to optional ink inspection. The existing retry modules supply planning and reconciliation rules. `verifier/photoOcr.js` retains worker ownership, guarded recognition, cancellation, the retained source image and the order of processing stages.

Shared page helpers sit below QR recovery: `qr/watermarkLayout.js` defines watermark margins and page regions, and `qr/paperGeometry.js` detects paper edges and maps page coordinates into image coordinates. PDF placement, OCR layout and camera preparation import these helpers directly. `qr/pageAlignedScan.js` owns QR sampling and recovery and retains its existing helper exports for callers using that entry point.

### Optional account attestation

`frontend/worker/` implements Google/Microsoft/Amazon account attestations. The browser handles the PDF and page evidence; the Worker receives constrained commitments, not full pages, document text, or photos. Private-key signing works without the Worker.

`byteCodec.js` provides shared byte/text encodings and hashing; `identityCodec.js` builds account identity encoding on those primitives. `sealFormat.js` uses both, while `attestation.js` adds commitments and attestation messages on top of the format. Existing codec exports remain available from `sealFormat.js` and `attestation.js`.

## Current protocol contracts

| Area | Authoritative document |
| --- | --- |
| Signed records, compression, chunk bounds, signatures | [COMPACT_SEALS_V3.md](COMPACT_SEALS_V3.md) |
| Signed page evidence, text/visual references, membership | [PAGE_REFERENCES.md](PAGE_REFERENCES.md) |
| Separate appended page bundles | [DOCUMENT_BUNDLES_V5.md](DOCUMENT_BUNDLES_V5.md) |
| Exact-file receipt checks | [FINAL_PDF_RECEIPTS.md](FINAL_PDF_RECEIPTS.md) |
| Optical recovery and print acceptance | [WATERMARK_DECODING.md](WATERMARK_DECODING.md), [WATERMARK_READABILITY_REQUIREMENTS.md](WATERMARK_READABILITY_REQUIREMENTS.md) |
| Independent sealing-time/verification OCR | [SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md) |
| Cryptographic/account trust and privacy | [ACCOUNT_ATTESTATION.md](ACCOUNT_ATTESTATION.md), [LICENSING_AND_COMPATIBILITY.md](LICENSING_AND_COMPATIBILITY.md) |

**Important retired design:** ordinary QRed payloads now use QR binary byte segments. A separate navigation QR opens qred.org; readable fallback instructions are permitted. Hidden data after a QR terminator or URL-in-padding is *not* part of the current carrier. Rectangular pale watermark geometry remains experimental independently of binary QR message formatting.

## Testing boundaries

| Change | Minimum proof |
| --- | --- |
| Signed binary record, compression or bundle | encoder/decoder tests + wrong-key or corrupt-chunk rejection |
| OCR extraction, baseline, alignment or review | real independent source-pixel recognition, unchanged acceptance, edited-digit/banner/missing-text cases |
| Camera or QR decoding | original photo/pixel tests, worker handoff, correct session lifetime, wrong-key/incomplete-chunk negative control |
| PDF rendering or watermark placement | final raster recovery, fallback test, printable artifact where practical |
| UI/offline workflow | both verifier routes, browser interaction and offline network guard |

A recovered QR is not a passing verification result. A synthetic render is not physical print/camera proof. See [SCANNER_INTEGRATION_COVERAGE.md](SCANNER_INTEGRATION_COVERAGE.md), [SEALING_OCR_ACCEPTANCE.md](SEALING_OCR_ACCEPTANCE.md), and [fixtures README](../tests/fixtures/README.md).

## Documentation policy

`SPECIFICATION.md` and `TECHNICAL_SPECIFICATION.md` are stable entry-point indexes. `REQUIREMENTS.md` points to the authoritative [business requirements](../BUSINESS_REQUIREMENTS.md); [requirements traceability](requirements-traceability.json) connects those expectations to representative tests. `KANBAN.md` is historical. When code or tests conflict with this map, investigate and repair the map and/or code; do not silently rewrite format behavior.

# QRed specification — navigation to the current format

> **Superseded draft.** The older version 0.2 text at this location described a hidden QR payload, scanner-visible URL padding, and a compulsory bootstrap QR in every code. Those mechanisms have been retired. This page is preserved as a stable link and points to the current specifications rather than reproducing obsolete instructions.

QRed carries cryptographically signed page evidence in one or more **ordinary QR binary byte segments**. A **separate** navigation QR, or a readable navigation caption when placement is constrained, directs the user to qred.org. Pale full-page watermark geometry is experimental and requires QRed-aware optical recovery.

- [Compact signed QRS3/QRS4/QRS6/QRS7 records and chunking](docs/COMPACT_SEALS_V3.md)
- [QRED5 appended document bundles](docs/DOCUMENT_BUNDLES_V5.md)
- [Page evidence and OCR semantics](docs/PAGE_REFERENCES.md)
- [Digital PDF receipts and exact-file verification](docs/FINAL_PDF_RECEIPTS.md)
- [Optical watermark decoding](docs/WATERMARK_DECODING.md)
- [Sealing-to-OCR acceptance requirements](docs/SEALING_OCR_ACCEPTANCE.md)
- [Navigation, licensing, compatibility and conformance claims](docs/LICENSING_AND_COMPATIBILITY.md)
- [Architecture and current module map](docs/ARCHITECTURE.md)

These documents describe the **reference implementation** and its acceptance requirements. Public documentation does not make the reference implementation OSI open source or turn QRed into a ratified standard.

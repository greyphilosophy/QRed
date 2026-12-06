# PDF optical scanning: phase measurements and bounded raster reuse

> Historical optimization report. Measurements and PR descriptions refer to the recorded revision, not a guarantee of current CI performance. See the [current CI guide](CI_SHARDING.md).


Analysis of the existing 18-case synthetic acceptance suite found approximately 199 seconds spent scanning PDFs, compared with about 35 seconds on independent verification OCR, in the successful CI run at https://github.com/greyphilosophy/QRed/actions/runs/47487217857.

To locate the slowest optical work without removing any recovery paths, scanPdfPage and scanPdfSeals now accept an **optional** onTiming({stage,milliseconds}) callback. Fixed stage labels distinguish PDF page rendering, full-page optical scanning, footer-region location, footer-symbol decoding, page-aligned recovery, and the historical QR-region fallback. They carry no page numbers, pixel data, OCR text, file names, QR payloads, or keys. Only the fictional test harness opts into recording these stages. Substage timings overlap the enclosing optical-pdf-scan measurement, so do not add those totals together.

Some PDFs contain appended QRed seal sheets after otherwise unsealed original pages. Previously, scanPdfSeals could render such an original once during optical discovery and again when the appended sheet referenced its authenticated image. It now holds up to **two** such original rasters in a **16 MiB**, RAM-only FIFO cache when an onOriginalPage callback is requested. If an image is too large or has been evicted, the original render path remains unchanged. No pixels are downsampled or written to a new cache on disk; the cache only lives for that scan call.

Crucially, this PR does **not** omit a single optical decode attempt, relax QR authentication, modify original-page OCR, change any deadline, or trust metadata instead of printed pixels. It first introduces observability and a narrow, independent optimization. Regression coverage includes the byte/page memory limits and a real appended-sheet round trip with full-resolution source-image recovery; other existing watermark, black-banner, unaltered/altered content, privacy and incomplete-sheet gates remain mandatory.

Use measured post-PR stage distributions to decide whether the next optimization should target page-aligned, footer-symbol, or legacy QR recovery. Performance claims require complete successful CI runs; eliminating redundant rendering alone may not materially change a suite dominated by QR recovery.
## Memory and blank-region improvements

The historical decoder now holds the unmodified source raster read-only until a found QR actually needs masking; a mutable copy is allocated only then. It also checks a region for **exactly white RGB** before allocating that region's cropped raster. The check explicitly ignores alpha, as before. It does not use brightness thresholds, so near-white modules, pale watermarks, black bars and damaged symbols still trigger the full scanning path. All recovery attempts and signature assertions remain, and a dedicated test checks that a rendered source raster remains byte-for-byte unchanged after masking recovered QR candidates. These changes may save allocations, but their wall-time impact must be measured rather than assumed.

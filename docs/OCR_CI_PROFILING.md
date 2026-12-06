# Sealing-to-OCR acceptance profiling

> Historical optimization report. Measurements and PR descriptions refer to the recorded revision, not a guarantee of current CI performance. See the [current CI guide](CI_SHARDING.md).


The QRed acceptance suite uses real Tesseract recognition on original pixels and retains deliberately altered-document checks. Existing cached freshly sealed originals remain shared; all timing-sensitive retries continue on one worker.

This change adds test-only performance summaries for source sealing, signature verification, optical PDF recovery, independent page OCR, and discrepancy comparison. The Node test adapter now serializes each canvas once before the existing trace observer and actual Tesseract worker; previously both observer and adapter serialized the same canvas.

Each existing synthetic artifact directory can include performance.json with allowlisted phase names, elapsed milliseconds, worker startup/recognition durations and recognition pass counts only. It contains no OCR text, document pixels, QR bytes, keys or customer data. The CI job already specifies QRED_TEST_ARTIFACT_DIR, so these files are retained with current OCR evidence. Local use: set QRED_PROFILE_OCR=1 to export performance reports.

Compare this PR against the successful [baseline run 47475495362](https://github.com/greyphilosophy/QRed/actions/runs/47475495362), which required ~200s of actual OCR test execution. Profiling itself does not guarantee a speedup; use the stage distributions to prioritize later production-safe work. Neither test assertions nor runtime OCR algorithms are weakened.
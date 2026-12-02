#!/usr/bin/env python3
"""Audit saved QRed evidence without OCR, detector, or QR decoder reruns.

Requires Pillow and cryptography. All inputs are read-only. Only --output is
written. Run from any directory; --workspace contains gray-experiments.
--frontend selects the candidate frontend and --validation selects saved new
results (default: WORKSPACE/improvements-validation). Original artifact labels
remain stable when results are relocated, for example to archive/measurements.
The audit independently hashes
PNG/RGBA/crop inputs, recomputes saved-region scores, and verifies recovered v3
signatures using Python Ed25519 rather than QRed's verifier implementation.
"""
import argparse
import base64
from collections import Counter
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import platform
import zlib

import cryptography
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from PIL import Image, __version__ as pillow_version


# Explicitly reviewed after the frozen ink replay. That replay consumes saved
# OCR geometry and does not execute this word-insertion helper.
PLACEMENT_FIX = {
    "path": "src/verifier/photoReadingOrder.js",
    "replayedSha256": "95b8245844981540ea3a081ccc346ee1b0d3c55e204ad7b9fac5d2d9122229c8",
    "reviewedSha256": "6ee8ad3aa56fdbe65113dab771eeec78a17334787bbc695082e95eefd6330545",
    "change": "Remote existing wide-gap rows no longer reject an otherwise clear local slot; new crop rows and intersecting/adjacent anchors with wide gaps still reject.",
    "retainedGuards": "Invalid geometry, column/row-order resets, overlapping or reversed words, and distinct observed engine-line conflicts remain rejected.",
    "targetedValidation": "116/116 tests passed, including real normal/tall black-banner unchanged and changed readings; source reviewed independently.",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def require(value, label):
    if not value:
        raise AssertionError(label)


def b64url(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def verify_payload(text, seal):
    require("#QRED3:" in text, "Audit only supports these saved v3 envelopes")
    raw = b64url(text.split("#QRED3:", 1)[1])
    require(sha(raw) == seal["payloadSha256"], "Recovered payload differs from fixture")
    require(raw[:4] == b"QRS3", "Expected an unchunked QRS3 envelope")
    flags = raw[4]
    require(not flags & ~31 and flags & 9 != 9, "Unsupported flags")
    header_size = 17 + (36 if flags & 4 else 0)
    header = bytearray(raw[4:4 + header_size])
    header[0] &= ~9
    signature = raw[4 + header_size:4 + header_size + 64]
    body = raw[4 + header_size + 64:]
    if flags & 8:
        body = zlib.decompress(body)
    elif flags & 1:
        body = gzip.decompress(body)
    public_key = b64url(seal["publicKey"])
    require(hashlib.sha256(public_key).digest()[:8] == header[9:17], "Key ID mismatch")
    message = b"QRed signed document v3\0" + header + body
    Ed25519PublicKey.from_public_bytes(public_key).verify(signature, message)
    return sha(raw)


def localizes(box, edit):
    # Independently implemented frozen posthoc localization criterion.
    bw, bh = box["x1"] - box["x0"], box["y1"] - box["y0"]
    ew, eh = edit["x1"] - edit["x0"], edit["y1"] - edit["y0"]
    overlap = max(0, min(box["x1"], edit["x1"]) - max(box["x0"], edit["x0"]))
    overlap *= max(0, min(box["y1"], edit["y1"]) - max(box["y0"], edit["y0"]))
    return (min(bw, bh, ew, eh) > 0 and overlap >= .25 * ew * eh
            and bw * bh <= 6 * ew * eh and bw <= max(3 * ew, 60)
            and bh <= max(3 * eh, 64))


def signature(regions):
    return sorted(tuple(r["bbox"][k] for k in ("x0", "y0", "x1", "y1"))
                  + tuple(r[k] for k in ("ink", "glyphs", "inkHeight")) for r in regions)


def pair_key(fixture):
    return tuple(fixture[k] for k in ("cohort", "template", "condition", "watermarkBlack", "profile"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=Path(__file__).resolve().parents[4])
    parser.add_argument("--frontend", type=Path)
    parser.add_argument("--validation", type=Path, help="Saved new results; defaults to WORKSPACE/improvements-validation")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    frontend = (args.frontend or workspace / "QRed-improvements/frontend").resolve()
    validation = (args.validation or workspace / "improvements-validation").resolve()
    output = args.output or validation / "independent-audit.json"
    artifacts, verified_images = {}, {}

    def load(label):
        prefix = "improvements-validation/"
        path = validation / label[len(prefix):] if label.startswith(prefix) else workspace / label
        raw = path.read_bytes()
        # Keep historical labels independent of the archive's directory layout.
        artifacts[label] = sha(raw)
        return json.loads(raw)

    def source_state(rows):
        mismatches = []
        for row in rows:
            current = sha((frontend / row["path"]).read_bytes())
            if current != row["sha256"]:
                mismatches.append({**row, "currentSha256": current})
        return {"files": len(rows), "unchangedFiles": len(rows) - len(mismatches), "mismatches": mismatches}

    def image_input(corpus, fixture, need_pixels=False):
        path = workspace / corpus / fixture["pngPath"]
        image_hash = sha(path.read_bytes())
        require(image_hash == fixture["imageSha256"], f"PNG changed: {path}")
        key = str(path.relative_to(workspace))
        if key not in verified_images or need_pixels:
            with Image.open(path) as source:
                rgba = source.convert("RGBA")
            require(rgba.size == (fixture["width"], fixture["height"]), "Source dimensions changed")
            pixel_hash = sha(rgba.tobytes())
            require(pixel_hash == fixture["pixelSha256"], f"RGBA changed: {path}")
            verified_images[key] = {"imageSha256": image_hash, "pixelSha256": pixel_hash}
            if need_pixels:
                return rgba
            rgba.close()
        return verified_images[key]

    ink = load("improvements-validation/ink/replay.json")
    ink_summary = load("improvements-validation/ink/summary.json")
    ink_metadata = load("improvements-validation/ink/metadata.json")
    require(ink["complete"] and ink["metadata"] == ink_metadata, "Incomplete/mismatched ink metadata")
    require(ink_summary["summary"] == ink["summary"], "Saved ink summaries differ")
    manifest = load("gray-experiments/corpus/manifest.json")
    frozen = load("gray-experiments/discovery/discovery.json")
    paired = load("gray-experiments/audit/default-budget/posthoc-audit.json")
    baseline_metadata = load("gray-experiments/ocr/metadata.json")
    inputs = ink_metadata["inputs"]
    for key, path in (("manifestSha256", "gray-experiments/corpus/manifest.json"),
                      ("previousSha256", "gray-experiments/discovery/discovery.json"),
                      ("pairedAuditSha256", "gray-experiments/audit/default-budget/posthoc-audit.json"),
                      ("baselineMetadataSha256", "gray-experiments/ocr/metadata.json")):
        require(inputs[key] == artifacts[path], f"Input digest mismatch: {key}")
    require(inputs["baselineModelSha256"] == baseline_metadata["modelSha256"], "Baseline model provenance changed")
    for recorded in (frozen["metadata"]["manifestSha256"], paired["inputs"]["manifestSha256"],
                     baseline_metadata["manifestSha256"]):
        require(recorded == inputs["manifestSha256"], "Frozen corpus mismatch")
    snapshot = ink_metadata["sourceBefore"]
    require(snapshot == ink["sourceAfter"] and sha(compact(snapshot["files"])) == snapshot["sha256"],
            "Ink source snapshot inconsistent")
    ink_sources = source_state(snapshot["files"])
    require(all(r["path"] in {"src/App.jsx", "src/SealVerification.jsx", PLACEMENT_FIX["path"]}
                for r in ink_sources["mismatches"]), "Ink source outside disclosed files changed after benchmark")
    for row in ink_sources["mismatches"]:
        if row["path"] == PLACEMENT_FIX["path"]:
            require(row["sha256"] == PLACEMENT_FIX["replayedSha256"]
                    and row["currentSha256"] == PLACEMENT_FIX["reviewedSha256"], "Unreviewed word-placement change")
    records = {r["id"]: r for r in ink["records"]}
    fixtures = {f["id"]: f for f in manifest["cases"]}
    frozen_rows = {r["id"]: r for r in frozen["cases"]}
    audit_rows = {r["caseId"]: r for r in paired["cases"] if r["arm"] == "primary-fix-pipeline"}
    require(len(records) == len(ink["records"]) == 198 and records.keys() == fixtures.keys(), "Ink case membership mismatch")
    controls = {pair_key(f): f for f in fixtures.values() if not f["altered"]}
    baselines, strict_rows = {}, {}
    crop_checks, tile_checks = 0, 0
    for case_id, record in records.items():
        fixture, prior, audit_row = fixtures[case_id], frozen_rows[case_id], audit_rows[case_id]
        baseline_path = workspace / "gray-experiments/ocr/raw" / f"{case_id}__primary-fix-pipeline.json"
        raw = baseline_path.read_bytes()
        require(sha(raw) == record["baselineSha256"] == prior["baselineSha256"] == audit_row["sourceSha256"],
                f"Baseline source mismatch: {case_id}")
        baseline = json.loads(raw)
        baselines[case_id] = baseline
        strict_path = workspace / "gray-experiments/discovery/raw" / f"{case_id}__primary-fix-plus-frozen-discovery.json"
        strict_rows[case_id] = json.loads(strict_path.read_bytes())
        require(record["imageSha256"] == fixture["imageSha256"] == prior["imageSha256"], "Ink PNG provenance mismatch")
        require(record["pixelSha256"] == fixture["pixelSha256"], "Ink RGBA provenance mismatch")
        require(record["previousRegions"] == prior["candidates"], "Frozen Python regions mismatch")
        require(record["baseline"]["falseSemanticDifferenceGroups"] == baseline["metric"]["falseSemanticDifferenceGroups"]
                == audit_row["falseSemanticDifferenceGroups"], "Baseline control counts mismatch")
        require(record["baseline"]["reviewCards"] == baseline["metric"]["currentUiReviewUnits"], "Baseline UI counts mismatch")
        rgba = image_input("gray-experiments/corpus", fixture, need_pixels=True)

        def check_crop(row):
            box = row.get("bbox", row.get("box"))
            coords = tuple(box[k] for k in ("x0", "y0", "x1", "y1"))
            require(all(isinstance(v, int) for v in coords), "Noninteger source crop")
            require(0 <= coords[0] < coords[2] <= rgba.width and 0 <= coords[1] < coords[3] <= rgba.height,
                    "Out-of-source crop")
            crop = rgba.crop(coords)
            require(sha(crop.tobytes()) == row["inputPixelSha256"], "Crop pixels differ from original source")
            crop.close()

        for prior_region in prior["candidates"]:
            check_crop(prior_region)
            crop_checks += 1
        for name, policy in record["policies"].items():
            require(policy["evaluated"], "Unevaluated policy")
            result, allowance = policy["result"], policy["allowance"]
            require(signature(result["regions"]) == signature(prior["candidates"]), "Python/JS candidate parity differs")
            expected_pixels = 2500000 if name == "standalone" else max(0, 2500000 - baseline["metric"]["textRetryPixels"])
            expected_ms = 3000 if name == "standalone" else max(0, 3000 - baseline["metric"]["textRetryElapsedMs"])
            require(allowance["maxPixels"] == expected_pixels and allowance["timeBudgetMs"] == expected_ms,
                    "Shared allowance reconstruction differs")
            require(result["coverage"]["processedPixels"] <= expected_pixels and len(result["regions"]) <= 2,
                    "Detector resource cap exceeded")
            require(sum(t["result"]["processedPixels"] for t in policy["tiles"]) == result["coverage"]["processedPixels"],
                    "Tile pixel accounting differs")
            for tile in policy["tiles"]:
                require(tile["pixels"] <= ink_metadata["limits"]["maxTilePixels"], "Tile cap exceeded")
                check_crop(tile)
                tile_checks += 1
            for region in result["regions"]:
                check_crop(region)
                crop_checks += 1
            expected_cards = record["baseline"]["reviewCards"] + len(result["regions"]) + int(not result["complete"])
            require(policy["review"]["actualUiCards"] == expected_cards == policy["review"]["combinedCardsWithoutDeduplication"],
                    "Inspection UI workload accounting differs")
        rgba.close()

    ink_counts = {}
    for name in ("standalone", "shared"):
        sites = []
        for case_id, fixture in fixtures.items():
            if not fixture["altered"]:
                continue
            record, audit_row = records[case_id], audit_rows[case_id]
            policy = record["policies"][name]
            control = controls[pair_key(fixture)]
            control_record = records[control["id"]]
            require(control_record["baselineSha256"] == audit_row["controlSourceSha256"], "Paired control source mismatch")
            require(all(control[k] == fixture[k] for k in ("expected", "evidence", "transform")), "Control content/geometry mismatch")
            require(len(fixture["edits"]) == len(policy["editResults"]) == len(audit_row["sites"]), "Site count differs")
            for index, edit in enumerate(fixture["edits"]):
                baseline = baselines[case_id]["metric"]["editResults"][index]["detected"]
                require(baseline == audit_row["sites"][index]["actual"]["detected"], "Baseline detection changed")
                actual = any(localizes(r["bbox"], edit["bbox"]) for r in policy["result"]["regions"])
                control_candidate = any(localizes(r["bbox"], edit["bbox"]) for r in control_record["policies"][name]["result"]["regions"])
                control_baseline = audit_row["sites"][index]["pairedControl"]["detected"]
                expected = {"baselineFlag": baseline, "candidateLocalizesSite": actual,
                            "combinedFlaggedSite": baseline or actual, "sameSiteControlCandidate": control_candidate,
                            "sameSiteControlBaseline": control_baseline,
                            "newCombinedFlaggedSiteVsControl": (baseline or actual) and not (control_baseline or control_candidate),
                            "newlyRescuedBaselineMissedSiteVsControl": actual and not (baseline or control_baseline or control_candidate)}
                require(all(policy["editResults"][index][key] == value for key, value in expected.items()), "Localization score differs")
                sites.append(expected)
        rows = list(records.values())
        unchanged = [r for r in rows if not r["altered"]]
        reasons = Counter(r["policies"][name]["result"].get("reason", "incomplete") for r in rows
                          if not r["policies"][name]["result"]["complete"])
        counts = {"cases": len(rows), "alteredSites": len(sites),
                  "baselineLocalizedFlags": sum(s["baselineFlag"] for s in sites),
                  "combinedLocalizedFlags": sum(s["combinedFlaggedSite"] for s in sites),
                  "missedSites": sum(not s["combinedFlaggedSite"] for s in sites),
                  "pairedRescuedBaselineMisses": sum(s["newlyRescuedBaselineMissedSiteVsControl"] for s in sites),
                  "completeInspections": sum(r["policies"][name]["result"]["complete"] for r in rows),
                  "incompleteReasons": dict(reasons), "exactFrozenPythonRegionCases": len(rows),
                  "returnedRegions": sum(len(r["policies"][name]["result"]["regions"]) for r in rows),
                  "controlBaselineFalseTextGroups": sum(r["baseline"]["falseSemanticDifferenceGroups"] for r in unchanged),
                  "controlExtraLocalizedCards": sum(len(r["policies"][name]["result"]["regions"]) for r in unchanged),
                  "controlIncompletePageCards": sum(not r["policies"][name]["result"]["complete"] for r in unchanged),
                  "controlTotalCards": sum(r["policies"][name]["review"]["actualUiCards"] for r in unchanged)}
        summary = ink["summary"][name]
        require(counts["combinedLocalizedFlags"] == summary["altered"]["combinedFlaggedSites"] == 138
                and counts["baselineLocalizedFlags"] == 62 and counts["missedSites"] == 18
                and counts["pairedRescuedBaselineMisses"] == 76, "Reported localization counts differ")
        require(counts["completeInspections"] == summary["completeInspections"] and dict(reasons) == summary["incompleteReasons"],
                "Reported completion counts differ")
        require(counts["controlTotalCards"] == summary["unchanged"]["actualUiCards"], "Reported card count differs")
        ink_counts[name] = counts

    reading = load("improvements-validation/reading-order/replay.json")
    historical_reading_label = "improvements-validation/reading-order/replay-before-anchor-fix.json"
    historical_reading = load(historical_reading_label)
    require(reading["complete"] and reading["recognitionCalls"] == 0 and reading["imageDecodes"] == 0,
            "Final reading-order replay is incomplete or includes recognition")
    require(reading["sourceHashes"][PLACEMENT_FIX["path"]] == PLACEMENT_FIX["reviewedSha256"]
            and historical_reading["sourceHashes"][PLACEMENT_FIX["path"]] == PLACEMENT_FIX["replayedSha256"],
            "Reading-order history does not cover the reviewed helper versions")
    require(reading["previous"]["sha256"] == artifacts[historical_reading_label]
            and reading["records"] == historical_reading["records"]
            and reading["old"] == historical_reading["old"] and reading["new"] == historical_reading["new"],
            "Final/historical reading-order metric records differ")
    reading_snapshot = reading["metadata"]["sourceBefore"]
    require(reading_snapshot == reading["sourceAfter"]
            and sha(compact(reading_snapshot["files"])) == reading_snapshot["sha256"],
            "Reading-order before/after source snapshots differ")
    primary_controls = sum(r["metric"]["falseSemanticDifferenceGroups"] for k, r in baselines.items() if not fixtures[k]["altered"])
    strict_controls = sum(r["metric"]["falseSemanticDifferenceGroups"] for k, r in strict_rows.items() if not fixtures[k]["altered"])
    strict_flags = sum(e["detected"] for k, r in strict_rows.items() if fixtures[k]["altered"] for e in r["metric"]["editResults"])
    corrected_controls = sum(r["falseSemanticDifferenceGroups"] for r in reading["records"] if not r["altered"])
    corrected_flags = sum(e["detected"] for r in reading["records"] if r["altered"] for e in r["editResults"])
    require((primary_controls, strict_controls, corrected_controls, strict_flags, corrected_flags) == (39, 42, 38, 78, 77),
            "Reading-order arms differ from reported scores")
    order_sources = source_state([{"path": k, "sha256": v} for k, v in reading["sourceHashes"].items()])
    require(not order_sources["mismatches"], "Source changed since final reading-order replay")
    control_changes = [{"id": r["id"], "primary": baselines[r["id"]]["metric"]["falseSemanticDifferenceGroups"],
                        "oldStrict": r["oldFalseGroups"], "correctedStrict": r["newFalseGroups"]}
                       for r in reading["changes"] if r["oldFalseGroups"] or r["newFalseGroups"]]

    qr_counts, verified_signatures = {}, 0
    for name, corpus, old_name in (("dense", "density-corpus", "density-normal-budget"),
                                   ("main", "corpus", "main-normal-budget")):
        report = load(f"improvements-validation/qr/{name}-known.json")
        qr_manifest = load(f"gray-experiments/{corpus}/manifest.json")
        old = load(f"gray-experiments/qr/{old_name}.json")
        expected = {f["id"]: f for f in qr_manifest["cases"] if f["qrExpectedPresent"]}
        require(report["complete"] and report["selected"] == len(expected), "Incomplete QR replay")
        require({r["id"] for r in report["cases"]} == expected.keys() == {r["id"] for r in old["cases"]}, "QR membership differs")
        require(report["corpusManifestSha256"] == old["corpusManifestSha256"]
                == artifacts[f"gray-experiments/{corpus}/manifest.json"], "QR corpus differs")
        require(sha(compact(report["sourceFiles"])) == report["sourceFingerprint"], "QR source snapshot inconsistent")
        sources = source_state(report["sourceFiles"])
        require(not sources["mismatches"], "QR production source changed")
        successes = 0
        for row in report["cases"]:
            fixture = expected[row["id"]]
            image_input(f"gray-experiments/{corpus}", fixture)
            require(row["imageSha256"] == fixture["imageSha256"] and row["inputPixelSha256"]
                    == row["pixelSha256"] == fixture["pixelSha256"], "QR original-pixel digest mismatch")
            require(row["sourceUnchanged"] and row["originalPixelsPreserved"], "QR preservation assertion failed")
            payloads = row["recoveredPayloads"]
            require(len(payloads) <= 1, "Unexpected competing/multipart payloads in this fixture set")
            require(bool(payloads) == row["validExactPayload"] == row["withinBudget"], "QR reported score differs")
            for text in payloads:
                digest = verify_payload(text, qr_manifest["seals"][fixture["sealId"]])
                require(row["decoded"][0]["payloadSha256"] == digest and row["elapsedMs"] < report["budgetMs"],
                        "QR posthoc payload/timing differs")
                successes += 1
                verified_signatures += 1
        baseline_successes = sum(r["photo"]["validExactPayloadWithinBudget"] for r in old["cases"])
        require(successes == report["summary"]["recoveredWithinBudget"], "QR summary differs")
        require((len(expected), baseline_successes, successes) == ((9, 1, 8) if name == "dense" else (174, 174, 174)),
                "QR comparison differs")
        qr_counts[name] = {"expectedPresent": len(expected), "baselineRecovered": baseline_successes,
                           "improvedRecovered": successes, "independentlyVerifiedEd25519Signatures": successes,
                           "sourceFingerprint": report["sourceFingerprint"], "sources": sources,
                           "newElapsedMedianMs": report["summary"]["medianMs"],
                           "oldElapsedMedianMs": old["summary"]["photo"]["elapsedMedianMs"]}

    require(verified_signatures == 182, "Unexpected signature total")
    script = Path(__file__).resolve()
    report = {
        "version": 1, "status": "passed", "generated": datetime.now(timezone.utc).isoformat(),
        "script": str(script), "scriptSha256": sha(script.read_bytes()),
        "runtime": {"python": platform.python_version(), "Pillow": pillow_version, "cryptography": cryptography.__version__},
        "method": "Read-only saved-artifact audit; no OCR, detector, QR decoder, browser, or mobile rerun.",
        "artifactSha256": artifacts,
        "originalPixels": {"uniquePngAndIndependentlyDecodedRgbaHashesChecked": len(verified_images),
                           "inkCropHashesChecked": crop_checks, "inkTileHashesChecked": tile_checks,
                           "scope": "PNG/RGBA/crops independently hashed with Python/Pillow. Before/after mutation assertions are saved runner evidence, not a re-execution."},
        "qr": {"cases": 183, "pythonEd25519SignaturesVerified": verified_signatures, "cohorts": qr_counts,
               "scoring": "Raw Base64URL payload hash and QRS3 signature independently checked; all 182 successes complete within 60000 ms. Invalid-scoring artifacts excluded.",
               "timingCaveat": "New timings include verification inside recovery; old timings measure optical decoding before posthoc verification. Startup/image I/O excluded; no isolated cryptographic overhead or statistical equivalence claim. Both saved runners use a 2s external stall guard; all successful cases finish inside the nominal allowance."},
        "ink": {"policies": ink_counts, "sourceSnapshotSha256": snapshot["sha256"], "sources": ink_sources,
                "postReplayWordPlacementFix": PLACEMENT_FIX,
                "boundariesReviewed": [
                    "replayInk.runPolicy receives exact original RGBA plus observed boxes/confidences only; observed strings are stripped.",
                    "Ground-truth edit locations and paired controls are used after all detector calls for scoring.",
                    "The production detector is inspection-only; it does not recognize crop text or edit transcripts.",
                    "photoOcr native-source adapter draws equal-size original-image tiles and maps boxes; no signed reference wording reaches discovery.",
                    "Native source decode is bounded by abort/deadline; late image results are cleaned up. Optional gate is disabled by default.",
                ],
                "caveats": [
                    "62 to 138/156 counts localized inspection flags, not independently recognized alteration text or proven tampering.",
                    "Shared allowance is reconstructed from prior retry timing/pixels, not a full new browser pipeline run.",
                    "Source reopen, browser worker startup/transfer, and post-retry comparison overhead are absent from replay timings.",
                    "Python parity applies to returned bbox/ink/glyphs/inkHeight fields. Shared scans can omit other areas; identical candidates do not prove unscanned areas clear.",
                    "23 extra shared control cards comprise 12 localized regions and 11 incomplete-page cards; broad incomplete cards receive no alteration-site credit.",
                    "93/198 complete means detector scan/candidate coverage is complete under its limits, not that pages are verified.",
                    "Typed-array bounds and whole Node process RSS are distinct; neither is measured mobile marginal memory, battery, or thermal cost.",
                    "App.jsx, SealVerification.jsx and the explicitly reviewed photoReadingOrder.js guard fix differ after the recorded source freeze. Detector/client/worker, photoOcr and card-counting source hashes remain unchanged; the full historical fingerprint is not the final candidate fingerprint.",
                    "The ink replay uses frozen observed boxes/confidences and does not execute photoReadingOrder.js. Its detector/scoring conclusions remain valid; final end-to-end OCR behavior requires separate validation of the placement fix.",
                ]},
        "readingOrder": {"primaryBaselineFalseControlGroups": primary_controls, "oldStrictFalseControlGroups": strict_controls,
                         "correctedStrictFalseControlGroups": corrected_controls, "oldStrictSiteFlags": strict_flags,
                         "correctedStrictSiteFlags": corrected_flags, "controlChanges": control_changes, "sources": order_sources,
                         "postReplayWordPlacementFix": PLACEMENT_FIX,
                         "historicalGeometryReplay": {"artifact": historical_reading_label,
                             "sha256": artifacts[historical_reading_label], "identicalMetricRecords": len(reading["records"])},
                         "scope": "Different arms, not a scorer discrepancy: primary OCR only; primary plus old strict discovered-crop insertion; same saved crop readings with corrected geometric insertion. The last arm loses one localized credit to a broad ambiguous-order inspection. None is a new OCR rerun."},
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"status": report["status"], "output": str(output), "qrSignatures": verified_signatures,
                      "images": len(verified_images), "ink": ink_counts, "changedUiSources": ink_sources["mismatches"]}))


if __name__ == "__main__":
    main()

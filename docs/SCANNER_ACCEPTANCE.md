# Scanner acceptance: test the camera workflow

A photo decoding successfully does not prove that the scanner can acquire that
photo. Report these three results separately: **saved-photo recovery**, **browser
camera workflow**, and **physical phone capture**. Never close a scanner failure
with only the first result.

## Required automated checks

Run the production build in a real browser. Mock only unavailable hardware,
never the framing decision, recovered seal, authenticated result, or OCR text.

- `tests/test_scanner_workflow.py`: stamp a synthetic invoice through the actual
  PDF UI, rasterize the entire stamped page at 240 DPI, and put that whole page
  into the camera workflow. Feed clipped, defocused, and moving previews, then a
  steady page. No shutter click or file input is allowed. Check no early capture,
  at least three clear guidance frames spanning 300 ms before requesting the photo,
  exactly one full-detail native photo, real signature authentication, an exact
  matched-word list with no document differences or OCR uncertainty, stopped
  tracks, and Finish & clear. When QRed's printed markings are identified,
  including its navigation caption, their separate caution must stay visible;
  it is not a document mismatch. Both `/` and `/verify.htm` run
  a clear case and a fixed 97%-print-scale, dimmed, JPEG-compressed case.
  In the latter case the page shifts by 1.8% of the frame width between
  guidance samples and must trigger the shutter while still swaying. A
  single sharp frame followed by a frozen camera feed must keep waiting.
  A 1536 × 1920 video stream supplies 1024 × 1280 guidance frames while
  the seal decoder receives the 2400 × 3000 native still. The 16:9 camera
  cases place the entire printed page at the four displayed guide corners
  in portrait and landscape windows and require an authenticated automatic
  capture on both verifier screens. A separate frame-sequence test moves
  a visible page corner across the 2.5% starting
  margin during the hold. The same page can finish the hold within the
  existing movement tolerance. Clipping, a new scene or a long frame gap
  requires the page to qualify again.
- `tests/test_photo_ocr_accuracy.py` rotates a synthetic landscape dispatch
  form through 0°, 90°, 180° and 270° without EXIF correction. Require a
  valid seal and a matching 2027 or a localized 2022 substitution at the
  original upright coordinates. Exercise manual clockwise correction too.
  `frontend/src/verifier/photoOrientation.test.js` checks independent
  reading without a QR and native-resolution crop coordinates.
- `tests/test_auto_capture.py`: keep the existing changed-text, mismatched-page
  retake, capture acknowledgement, separate low-resolution preview/native still,
  unavailable/rejected/undersized native-photo, and explicit recovery checks.
  In the main camera, dismiss a failed scan and retry with the camera still
  open. Dismissal clears the save action without another download or capture.
- In the main camera, standalone verifier and page retake, a failed manual
  capture or a timeout pauses automatic capture until retry. For an automatic
  acquisition failure, require the movement check before another automatic shot.
- `tests/test_scanner_usability.py`: keep main-camera selection, orientation,
  guide/control geometry, worker backpressure, cancellation, same-camera resume,
  and offline checks. Component tests also guard delayed camera startup and
  picker cancellation so stale work cannot resume or replace a closed session.
- `tests/test_capture_performance.py`: retain the short clear-page latency gate.
  The production-PDF workflow separately logs time to authenticated page, OCR
  time, and longest UI task. Its generous CI limits detect gross regressions;
  they are not mobile performance claims.
- Decoder acceptance and unit tests remain necessary for perspective, colored
  text, illumination, multipart recovery, corruption, deadlines, and signature
  failures. They complement the camera gate; they cannot replace it.
- Protect handoffs with a case that requires the connected methods to cooperate.
  Confirm a deliberate disconnection or negative control fails to complete the
  workflow; success through another path is not coverage of that connection.
  See `SCANNER_INTEGRATION_COVERAGE.md` for the current checks and remaining cases.

Example local run after installing the repository's Python/browser dependencies:

```sh
cd frontend && npm ci && npm run build
npm exec vite preview -- --host 127.0.0.1 --port 3000
# In another shell, from the repository root:
QRED_BASE_URL=http://localhost:3000 pytest -v --durations=10 \
  tests/test_scanner_workflow.py tests/test_auto_capture.py \
  tests/test_capture_performance.py tests/test_scanner_usability.py
```

The existing CI catch-all E2E shard includes every new test file automatically.
An assertion failure must block acceptance, not be marked expected-to-fail,
removed from the shard, or resolved by weakening the scenario until it passes.

## Physical acceptance, separately reported

Canvas streams and a simulated `ImageCapture` cannot validate camera permission,
real autofocus/exposure, native-photo API support, sensor detail, motion blur,
thermal throttling, printer ink, or real phone latency. Saved JPEG replay cannot
validate any earlier capture stage either. Keep the print reliability gate in
`WATERMARK_READABILITY_REQUIREMENTS.md` open until its physical criteria pass.

For the exact candidate build on each supported phone/browser:

1. Open QRed normally, start Check document, grant the requested camera access,
   and frame a complete printed page. Record the initial preview condition and
   whether guidance actually helps the user obtain a photo. Do not substitute a
   gallery upload and count it as a successful automatic capture.
2. Try normal lighting, dim/uneven lighting, mild tilt, and hand movement. Include
   a dense text/table page and the actual production layout (single watermark,
   multipart watermark, or footer). Count every initial attempt, including
   waiting indefinitely or timing out before a photo is obtained.
3. Hold still until “Photo captured. You can move your phone.” appears over the
   preview. Move the camera immediately and verify QRed finishes reading the
   captured page. The framing corners should disappear while processing and
   return when framing resumes. The movement cue should persist across decoder
   stages for a camera photo. A failed shutter or a selected file should never show it.
   Record its reported source and pixel dimensions, then separately record seal
   authentication and printed-text result. Alter a harmless word/amount on a
   synthetic print and confirm a difference is surfaced, not called a match.
4. Cancel a capture, dismiss the photo picker, retake, rotate, and Finish & clear.
   Confirm usable recovery without reloading, no stale result, no repeat capture
   of stationary paper, and no camera indicator left on after ending the check.
5. Repeat with offline resources prepared. Test a browser without native-still
   support: it must explain the explicit photo-choice fallback, never quietly
   decode video pixels. Record it as **fallback**, not hands-free success.

Use a concise record per attempt: commit/build, route, phone/browser, paper/layout,
printer resolution/scaling, lighting/motion, time to usable preview, guidance,
time to photo/source/dimensions, time to authenticated seal, time to text verdict,
result, and recovery behavior. Repeating only the best frame hides acquisition
failures. Report complete successful workflows / all attempts, not successful
decodes / selected photos. Keep any real private documents and photographs local
unless their publication was explicitly authorized.

## Failure triage and release language

### Replay every reported original before closing a photo bug

Keep the original JPEG unchanged, including EXIF orientation and ICC profile.
Browser color conversion and resizing are part of the product path; decoded
Node pixels, crops and PNG conversions are diagnostic experiments, not a pass
for the original file. Record the first failing stage before changing code.

After building the candidate, run the private replay locally:

```sh
python tools/replay_photo_files.py /private/page1.jpg /private/page2.jpg \
  --output /private/candidate-results.json
```

It exercises both production screens offline after preparing local assets,
retains the standard decoder budget, and records input hashes, build/browser,
stage timings, authenticated page counts, OCR differences, first-reading review
counts, and clearing. It saves no pixels, payloads or document wording. Exit 1
also covers readable seals with unresolved text: never report that as a complete
verification pass. Compare the same files and stage metrics before and after.

For each root cause, add a non-private regression that failed before the fix.
Keep changed amounts, missing words and faint additions as negative controls.
A contrast-assisted whole-page read still calls for inspection of pale marks.
For a focused reread, verify that an independently recovered signed phrase
disappears from the review queue and counts. Any remaining discrepancy at that
location still needs a decision. Keep original-only additions reviewable.

The Galaxy Z Flip6 is a physical acceptance target. Mobile viewport/touch replay
tests layout, and CPU throttling can expose budget failures; neither reproduces
its camera, autofocus, image processing, memory pressure or thermal behavior.
Continue to record actual phone/browser trials separately.

### Release wording

Find the first failed stage: camera start, framing/focus hold, native acquisition,
seal decoding, authentication, OCR, or lifecycle/retry. Preserve a synthetic
regression at that stage and rerun the entire camera workflow after the fix.
Record saved-photo improvements independently. An accurate release summary is
"synthetic browser workflow passes; physical-phone acceptance pending" until
physical evidence supports a stronger claim.

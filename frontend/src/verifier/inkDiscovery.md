# Bounded original-pixel ink inspection

`inkDiscovery.js` ports the morphology used by the frozen watermark experiment
to dependency-free JavaScript. This is a **region-only inspection aid**, not an
OCR engine or an automatic claim that a document was altered. The caller opts
in; the normal OCR transcript, model, and comparison rules remain separate.

## Independence

The API receives original-view pixels and observed word boxes/confidences. The
planner discards recognized text and all other word fields before sending
metadata to the worker. Signed wording, signed geometry, expected transcripts,
and known alteration locations are not inputs. Grayscale morphology measures
local narrow-stroke residuals; no shade is categorically exempted as a watermark.

The pixel buffer is never resized or contrast-enhanced by discovery. Candidate
coordinates refer to the source supplied by the caller. If ordinary OCR used a
smaller canvas, a native-image adapter must transform observed boxes to source
coordinates, and transform returned boxes back for the existing review UI.
This coordinate mapping belongs to the caller, not to a signed layout.

## API and budget

```js
const result = await discoverUnobservedInk(source, observedWords, {
  signal,
  timeBudgetMs: remainingRetryTime,
  maxPixels: remainingRetryPixels,
});
```

`source` is either a canvas or `{width, height, readTile(x, y, w, h)}`. A custom
`readTile` may return an ImageData-like object or a Promise for one. It must
return a **fresh, exact-size owned byte buffer**, never a view into a retained
source image. The buffer is transferred to the worker and cleared there when
that tile finishes. Late adapter reads are discarded after cancellation.

The hard limits are:

- 60 million source pixels; no more than 32768 pixels on either dimension.
- At most 2.5 million processed pixels, including overlapping tile halos.
- At most three seconds, further restricted by the caller's remaining budget.
- One tile in flight, at most 1536 pixels wide and 1,572,864 pixels in area.
- 8192 observations, 50,000 components, and 8192 qualifying glyphs per tile.
- 64 intermediate candidates per tile and two returned inspection regions.

The planner visits the image in deterministic row-major order. It uses a
smaller final band when the remaining allowance cannot hold a regular tile;
it retains original resolution and the required halo. No remaining work is
hidden by resizing the image or by calling unprocessed area clear.

The worker allocates three byte arrays and one four-byte flood queue once, sized
to the largest planned tile, and reuses them for every tile in that inspection.
Including transferred RGBA, that is 11 bytes per tile pixel (16.5 MiB at the
maximum tile size), plus a bounded line deque, glyph objects, and metadata.
This is an allocation accounting bound, **not measured browser RSS**. The
retained source image/canvas and existing OCR worker remain separate. No
page-sized label array, second OCR worker/model, or new runtime dependency is
introduced.

The external client timer terminates a stalled worker; cooperative worker
checks stop between bounded loop chunks. `AbortError` rejects the operation.
Other failures return explicit incomplete inspection and preserve candidates
from completed tiles. Requested in-flight tile pixels count toward consumed
work even if the deadline or worker failure prevents coverage confirmation.

`prepareInkDiscovery()` is best-effort warming of the content-hashed public
worker asset when a service worker already controls the page. It never throws
or makes primary OCR depend on a successful fetch. Missing offline worker code
must leave inspection incomplete; it does not turn into a successful empty
result.

## Result semantics

```js
{
  regions: [{ bbox, ink, glyphs, inkHeight }],
  complete,
  reason, // only present when incomplete
  coverage: { scannedPixels, totalPixels, processedPixels, tiles, plannedTiles },
  candidateCount
}
```

`scannedPixels` counts completed, nonoverlapping tile cores. `processedPixels`
counts actual requested tile area, including halos. `complete` becomes false
for skipped area, deadlines, unsupported or invalid inputs, worker/read errors,
component limits, clipped tile-boundary candidates, or more candidate regions
than can be displayed. A successful pass is never proof that all visible
marks were found: these are morphology/inspection coverage metadata.

## Known detection limits

The inherited algorithm requires at least five glyph-like components and a
line-like shape. It excludes already observed word boxes and refuses candidate
crops that intersect them. Consequently it can miss short changes, writing
inside recognized word boxes, handwriting, broad graphics, or marks below its
local-contrast sensitivity. These limits remain visible in experiment results;
there is no inferred wording or expected-text-assisted repair.

Two core strips cover the experiment's 1344 by 1704 images in approximately
2.47 million processed pixels at the typical observed glyph height. Less
remaining budget or a much larger native capture gives partial coverage.
Do not reuse the frozen whole-page Python score as the score of this bounded
integration; replay actual limits and account for incomplete results.

For deterministic replay, import `planInkDiscovery`, `inspectInkTile`, and
`finishInkDiscovery` directly. `createInkDiscoveryWorkspace(maxTilePixels,
maxTileDimension)` can be passed as `{workspace}` to each `inspectInkTile` call
to reproduce the worker's scratch reuse. The Node runner must extract exactly the planned
RGBA tiles, keep the original image immutable, and never pass fixture truth
into the planner or morphology. The combined caller should use the same
remaining time/pixel allowance as production.

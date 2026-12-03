# Quadrant capacity experiment

This prototype tests a concrete optimization for uneven page foreground: move a
small amount of payload out of a quadrant that fails the aligned watermark
preflight, while retaining the exact signed record and four H-level QR symbols.
It is isolated experimental code; the production planner and reader do not
import it.

## Observed result

The frozen case uses a 2,584-byte signed fictional record and an identical dark
striped foreground over the top-left watermark. The QR footprints, H correction
level, pale gray (230/255), and foreground coordinates remain fixed.

| Allocation | Envelope bytes per quadrant | QR versions at H | Clean preflight | Softened preflight |
| --- | --- | --- | --- | --- |
| Equal | 646, 646, 646, 646 | 29, 29, 29, 29 | 3/4; top-left missing | 3/4; top-left missing |
| Unequal | 618, 656, 655, 655 | 28, 29, 29, 29 | 4/4 exact | 4/4 exact |

Moving **28 bytes** from the first quadrant crosses its next QR version boundary.
The other three receive 10, 9, and 9 bytes, respectively, while retaining their
existing versions. The top-left symbol changes from 133 to 129 modules along
each axis; its narrow physical module dimension increases from 1.8947 pt to
1.9535 pt. Every transport also has its unchanged 40-byte chunk header.

Both successful preflight recoveries verify `VALID`. Reassembling the candidate
transports yields the original signed envelope byte for byte, with SHA-256:

```text
4c8915b530dfc4328d9f28d4608773657ac22aedcde35487a285d9cdfbf89dd1
```

**The demonstrated benefit is preflight acceptance.** The independent production
photo pipeline, `decodePhotoWithRecovery`, recovers all four exact parts with
valid signatures for **both** allocations, clean and softened. The recorded
unequal runs take longer. See [results/optical-photo-report.json](results/optical-photo-report.json)
for complete measured timings and decoder stages; these are individual runs,
not a statistical performance benchmark. This case does not demonstrate better
overall photo recovery or faster photo scanning.

| Allocation | Clean photo | Softened photo |
| --- | --- | --- |
| Equal | 4/4 exact, `VALID`; 5.483 s | 4/4 exact, `VALID`; 4.873 s |
| Unequal | 4/4 exact, `VALID`; 8.597 s | 4/4 exact, `VALID`; 9.285 s |

Changing the allocation also changes QR contents, masks, and codeword placement.
The experiment does not isolate enlarged modules as the sole cause of the
preflight improvement. It does show that equal splitting is not always the most
recoverable representation for the existing aligned scan.

## Scope of the fixture

This is a **synthetic optical benchmark**, using the already-public fictional
fixture in `tests/fixtures/adaptive-watermark/expected.json`. Its immutable
signed record is an oracle for transport integrity. The independently generated
striped foreground is not asserted to match that record's signed page evidence.
This does not establish source-evidence acceptance for a newly signed PDF, or
physical printer/phone reliability.

The raster is 1224 × 1584 pixels, representing a Letter page at 144 dpi. It uses
the production four-quadrant watermark regions. Foreground pixels lie within
`143 <= x < 579`, `165 <= y < 738`, with horizontal pitch 16 px, dark stroke
9 px, phase 4 px, and gray 18/255. These positions do not depend on the QR
modules or expected payload. A blank-foreground control recovers all four equal
parts. Softened variants use the production `simulatePrintPhoto` function.

The aligned decoder receives page bounds, as it does during preflight, but no
expected payloads, versions, allocations, or public key. The photo comparison
adds a neutral border, removes PDF bounds, and calls the production authenticated
photo interface with its ordinary public fixture key and unchanged 60-second
budget. Expected payloads are used only in assertions after decoding. Both
paths check that scanning leaves input pixels unchanged.

## Allocation policy

`quadrantAllocationCandidates` takes the union of part indexes missing from the
balanced H candidate's actual clean and softened preflight scans. It:

1. Reuses production transport completeness, digest, PDF-envelope, and identity
   validation before reconstructing the signed envelope.
2. Tries up to three smaller QR version thresholds in failed quadrants by
   default. The helper has an explicit hard ceiling of eight candidates.
3. Redistributes the remaining bytes among readable quadrants, respecting each
   recipient's H capacity and the existing minimum physical module size.
4. Preserves all record bytes, transport version, geometry, pale ink, correction
   level, and the requirement to recover all four parts.

The helper proposes candidates; actual clean and softened recovery determines
acceptance. It does not infer recoverable capacity from a percentage of white
page area. An allocation can be feasible in bytes and still fail optically.
There is no candidate when every quadrant fails or none fails, and impossible
physical capacity yields no candidates.

The first candidate passes the fixed asymmetric fixture. The production change
suggested by this result is a **conditional bounded retry after equal-split
preflight failure**, not a blanket replacement of equal allocation. Before
integration, it needs actual PDF-rendering/source-evidence coverage and a varied
page corpus to quantify acceptance, scanner latency, and added sealing cost.
The full reader's ability to rescue the equal split is also evidence that a
stronger preflight fallback deserves comparison. Neither path changes the
four-of-four transport requirement.

## Reproduce

Start from the repository root with the frontend dependencies installed by
`npm ci`. The experiment was developed on production commit
`ff697ad1df429bb519d63a1490f91e1ce4766fac`.

From `frontend/`, run the integrity tests and deterministic preflight case:

```bash
npm test -- scripts/quadrantCapacity --maxWorkers=1 --minWorkers=1
```

The photo benchmark is opt-in. Run all ten tests, including both allocations
under both photo conditions, with:

```bash
QRED_QUADRANT_PHOTO=1 npm test -- scripts/quadrantCapacity --maxWorkers=1 --minWorkers=1
```

Normal runs do not write files. To emit the report JSON and four comparison
rasters, set an output directory:

```bash
QRED_QUADRANT_PHOTO=1 QRED_QUADRANT_OUTPUT=/tmp/qred-quadrant-capacity npm test -- scripts/quadrantCapacity --maxWorkers=1 --minWorkers=1
```

Each test constructs its own inputs. The photo comparison does not depend on a
previous preflight run, PNG file, winner JSON, or writable output directory.
`QRED_QUADRANT_SEARCH=1` explicitly enables the exploratory stripe parameter
search in `opticalProbe.test.js`; the default uses the pinned fixture only.

## Files

| File | Purpose |
| --- | --- |
| `allocation.mjs` | Bounded unequal allocation and exact-envelope proof |
| `allocation.test.js` | Eight v3/v4 integrity, capacity, geometry, and validation tests |
| `fixture.mjs` | Deterministic independent foreground renderer and optional report writers |
| `opticalProbe.test.js` | Actual failure-driven candidate selection and clean/softened preflight proof |
| `opticalPhoto.test.js` | Independent production photo comparison, opt-in |
| `results/` | Captured reproducible-run reports and validation summary |

The v4 integrity test uses an explicitly public fictional signing key already
present in the repository. No private document or user signing key is included.

Captured validation: **3 test files, 10 tests passed in 33.28 seconds**. The
production source revision, runtime version, and command are recorded in
[results/validation.json](results/validation.json).

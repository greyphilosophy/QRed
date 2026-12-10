import { beforeEach, expect, it, vi } from "vitest";
import QRCode from "qrcode";
import { chooseVersions, locatePaper, pageHomography, pageWatermarkRegions, paperBrightnessMap, photoPageSizes, refineSingles, refineQuadrants, refinePage, sampledMatrix, versionPatternMatches } from "./pageAlignedScan.js";
import { recoverRefinedQrRegion } from "./pageAlignedRecovery.js";

vi.mock("./pageAlignedRecovery.js", () => ({ recoverRefinedQrRegion: vi.fn() }));
beforeEach(() => recoverRefinedQrRegion.mockReset().mockReturnValue(null));

// Margins refer to the ORIGINAL PDF page in points, not the photographed
// pixels. In particular, 54pt must NOT become "3%" on every paper size.
it.each([
  [612, 792], [595.28, 841.89], [841.89, 1190.55], [612, 1008], [792, 1224], [792, 612],
])("preserves the physical watermark margins on a %i by %i point page", (width, height) => {
  for (const marginPoints of [36, 54]) {
    const size = { width, height }, options = { marginPoints };
    const [whole] = pageWatermarkRegions(1, size, options);
    expect(whole.x * width).toBeCloseTo(marginPoints, 8);
    expect(whole.y * height).toBeCloseTo(marginPoints, 8);
    expect((whole.x + whole.width) * width).toBeCloseTo(width - marginPoints, 8);
    expect((whole.y + whole.height) * height).toBeCloseTo(height - marginPoints, 8);
    const quadrants = pageWatermarkRegions(4, size, options);
    expect(quadrants).toHaveLength(4);
    quadrants.forEach((region, index) => {
      expect(region.x * width).toBeCloseTo(index % 2 ? width / 2 : marginPoints, 8);
      expect(region.y * height).toBeCloseTo(index >= 2 ? height / 2 : marginPoints, 8);
      expect(region.width * width).toBeCloseTo(width / 2 - marginPoints, 8);
      expect(region.height * height).toBeCloseTo(height / 2 - marginPoints, 8);
    });
    expect(pageWatermarkRegions(1, size, { ...options, legacy: true }))
      .toEqual([{ x: .03, y: .03, width: .94, height: .94 }]);
  }
  expect(() => pageWatermarkRegions(1, { width, height }, { marginPoints: 48 })).toThrow("Unsupported");
  expect(() => pageWatermarkRegions(1, { width: 108, height })).toThrow("too small");
});

// The frame height limits the width of an upright sheet in a wide camera
// feed. Even a Letter page filling 92% of a 16:9 frame's height is under
// 40% of its width. Use the shorter dimension for the horizontal evidence.
it("locates an upright sheet narrower than forty percent of a wide frame", () => {
  const width = 800, height = 450, data = new Uint8ClampedArray(width * height * 4).fill(60);
  for (let y = 20; y <= 429; y++) {
    data.fill(200, (y * width + 242) * 4, (y * width + 558) * 4);
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const image = { width, height, data }, original = data.slice();
  const quad = locatePaper(image);
  expect(quad).toHaveLength(4);
  const expected = [[242, 20], [557, 20], [557, 429], [242, 429]];
  quad.forEach((point, i) => {
    expect(point.x).toBeCloseTo(expected[i][0], 5);
    expect(point.y).toBeCloseTo(expected[i][1], 5);
  });
  expect(data).toEqual(original);
  // A uniform frame is not a page; the lower horizontal cutoff cannot
  // invent an outline without optical evidence. Ordinary finder-based
  // scanning remains the fallback when no distinguishable border exists.
  const blank = new Uint8ClampedArray(data.length).fill(200);
  expect(locatePaper({ width, height, data: blank })).toBeNull();
});

function hypothesis(score) {
  return { mapping: (u, v) => ({ x: u * 0.97, y: v * 0.97 }),
    fullMapping: (u, v) => ({ x: u, y: v }),
    region: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    versions: [{ version: 28, score }, { version: 30, score: score - 0.02 }] };
}

// Nearby orientation/format scores are not reliable enough to let one
// hypothesis spend every retry on neighboring versions. Give the four
// strongest viable hypotheses their first version before widening each.
it("reaches a close-scoring orientation before neighboring versions exhaust the retry budget", () => {
  const candidates = [hypothesis(0.73), hypothesis(0.725), hypothesis(0.72), hypothesis(0.71)];
  const recovered = { seal: "scheduler-test-result", code: { version: 28 } };
  recoverRefinedQrRegion.mockImplementation((_image, mapping, _region, version) =>
    mapping === candidates[2].mapping && version === 28 ? recovered : null);
  expect(refineSingles({}, candidates)).toEqual([recovered]);
  expect(recoverRefinedQrRegion.mock.calls.length).toBeLessThanOrEqual(16);
});

it("keeps a single 16-region limit across competing mappings and versions", () => {
  const candidates = Array.from({ length: 20 }, (_, i) => hypothesis(0.9 - i * 0.01));
  expect(refineSingles({}, candidates)).toEqual([]);
  expect(recoverRefinedQrRegion).toHaveBeenCalledTimes(16);
});

// Finder/timing evidence at 97% scale can identify the version even
// when the local alignment search needs the full-size starting grid.
// Both guesses consume the existing page-wide single-code budget.
it("retries the full-scale grid after rejecting a reduced-scale optical candidate", () => {
  const candidate = hypothesis(0.9), image = {};
  const rejected = { seal: "rejected-optical-candidate", code: { version: 28 } };
  const accepted = { seal: "accepted-optical-candidate", code: { version: 28 } };
  recoverRefinedQrRegion.mockImplementation((_image, mapping, _region, version) =>
    version === 28 ? (mapping === candidate.mapping ? rejected : accepted) : null);
  const acceptPayload = vi.fn(seal => seal === accepted.seal);
  expect(refineSingles(image, [candidate], () => true, acceptPayload)).toEqual([accepted]);
  expect(recoverRefinedQrRegion.mock.calls).toEqual([
    [image, candidate.mapping, candidate.region, 28],
    [image, candidate.fullMapping, candidate.region, 28],
  ]);
  expect(acceptPayload.mock.calls).toEqual([[rejected.seal], [accepted.seal]]);
});

it("charges both scales to the same budget and widens versions only after competing grids", () => {
  const candidates = Array.from({ length: 4 }, () => hypothesis(0.9));
  const image = {};
  expect(refineSingles(image, candidates)).toEqual([]);
  const expected = [28, 27].flatMap(version => candidates.flatMap(candidate => [
    [image, candidate.mapping, candidate.region, version],
    [image, candidate.fullMapping, candidate.region, version],
  ]));
  expect(expected).toHaveLength(16);
  expect(recoverRefinedQrRegion.mock.calls).toEqual(expected);
});

it("does not repeat an identical full-scale grid", () => {
  const candidate = hypothesis(0.9), image = {};
  candidate.fullMapping = candidate.mapping;
  candidate.versions = [{ version: 28, score: 0.9 }];
  expect(refineSingles(image, [candidate])).toEqual([]);
  expect(recoverRefinedQrRegion.mock.calls).toEqual([28, 27, 29, 26, 30].map(version =>
    [image, candidate.mapping, candidate.region, version]));
});

it("stops refinement between candidates when the photo deadline expires", () => {
  let checks = 0;
  expect(refineSingles({}, [hypothesis(0.9)], () => checks++ < 1)).toEqual([]);
  expect(recoverRefinedQrRegion).toHaveBeenCalledTimes(1);
});

// A patterned table can have two almost-black corners. Averaging their
// colours with the bright pattern hides its chroma and mistakes that
// pattern for paper. Require chromatic evidence from two corners instead.
// Don't require paper to exceed 218: real photos often expose white as ~190.
it("finds mildly tinted paper on a patterned desk with two dark corners", () => {
  const width = 400, height = 520, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = x >= 35 && x <= 365 && y >= 30 && y <= 490;
    const rgb = inside ? (y < 110 ? [205, 190, 197] : [200, 200, 200])
      : y > 510 ? [15, 14, 17] : (Math.floor(x / 18) + Math.floor(y / 23)) % 2
        ? [150, 100, 180] : [60, 43, 67];
    data.set([...rgb, 255], (y * width + x) * 4);
  }
  const quad = locatePaper({ data, width, height });
  const expected = [[35, 30], [365, 30], [365, 490], [35, 490]];
  expect(quad).toHaveLength(4);
  quad.forEach((point, i) => {
    expect(Math.abs(point.x - expected[i][0])).toBeLessThan(3);
    expect(Math.abs(point.y - expected[i][1])).toBeLessThan(3);
  });
});

// On dense symbols, nearby versions can fit the same three finders. With
// both version fields covered, either timing stripe must break that tie
// before the scanner spends its limited alignment retries on the wrong grid.
it.each([35, 40])("ranks dense v%i by either visible timing stripe", version => {
  const { modules } = QRCode.create("Fictional timing pattern control", { version, errorCorrectionLevel: "L" });
  const { size } = modules;
  const width = size * 4, height = size * 6;
  const region = { x: 0, y: 0, width: 1, height: 1 };
  const mapping = (u, v) => ({ x: u * width, y: v * height });
  const field = (row, col) => row < 6 && col >= size - 11 && col < size - 8;
  const timing = (row, col) => row === 6 && col >= 11 && col < size - 11;
  function rank(visible) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const row = Math.floor(y / 6), col = Math.floor(x / 4);
      const covered = field(row, col) || field(col, row) ||
        (visible !== "row" && timing(row, col)) || (visible !== "column" && timing(col, row));
      const offset = (y * width + x) * 4;
      // A shadow across the middle of the page makes bare paper darker
      // than ink at the corners. Read timing against the local paper level.
      const distance = Math.abs(x / width + y / height - .5);
      const paper = Math.round(130 + 90 * Math.min(1, Math.max(0, (distance - .29) * 7)));
      const gray = modules.get(row, col) ? Math.round(.84 * paper) : paper;
      data[offset] = data[offset + 1] = data[offset + 2] = covered ? 25 : gray;
    }
    const image = { data, width, height, paperAt: paperBrightnessMap({ data, width, height }, mapping) };
    expect(versionPatternMatches(image, mapping, region, version)).toBe(false);
    return chooseVersions(image, mapping, region);
  }

  const hidden = rank("neither");
  const tied = hidden.filter(candidate => candidate.score === hidden[0].score);
  expect(tied.map(candidate => candidate.version)).toEqual(expect.arrayContaining([version - 1, version]));
  for (const stripe of ["row", "column"]) {
    const [first, second] = rank(stripe);
    expect(first.version, stripe).toBe(version);
    expect(first.score, stripe).toBeGreaterThan(second.score);
  }
});

// Slight camera roll can move coarse finder/timing samples across ink
// edges and favor a neighboring size. Let either public BCH version
// field support the ranking BEFORE the bounded alignment retries. This
// is a positive hint only: obscured fields retain the existing fallback.
it("uses a visible version field to disambiguate nearby grid sizes, without requiring it", () => {
  const symbol = QRCode.create("QRed public version evidence ranking fixture", {
    version: 28, errorCorrectionLevel: "L",
  });
  const size = symbol.modules.size, cellX = 8, cellY = 12, margin = 60;
  const width = size * cellX + 2 * margin, height = size * cellY + 2 * margin;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const row = Math.floor((y - margin) / cellY), col = Math.floor((x - margin) / cellX);
    const inside = row >= 0 && col >= 0 && row < size && col < size;
    const gray = inside && symbol.modules.get(row, col) ? 205 : 245;
    const offset = (y * width + x) * 4;
    data[offset] = data[offset + 1] = data[offset + 2] = gray;
    data[offset + 3] = 255;
  }
  const image = { data, width, height }, region = { x: 0, y: 0, width: 1, height: 1 };
  // A plausible coarse placement error makes finder/timing evidence alone
  // favor v30, then v29. The printed BCH field still identifies v28.
  const mapping = (u, v) => ({
    x: margin + size * cellX * (0.5 + (u - 0.5) * 0.98) - 8,
    y: margin + size * cellY * (0.5 + (v - 0.5) * 0.98) + 12,
  });
  expect(chooseVersions(image, mapping, region)[0].version).toBe(28);

  // Cover both sampled fields with opaque ink. Missing evidence must not
  // count as matching BCH bits or exclude the old finder/timing fallback.
  for (let i = 0; i < 18; i++) {
    const row = Math.floor(i / 3), col = size - 11 + i % 3;
    for (const [r, c] of [[row, col], [col, row]]) {
      const p = mapping((c + 0.5) / size, (r + 0.5) / size);
      const offset = (Math.round(p.y) * width + Math.round(p.x)) * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 25;
    }
  }
  const obscured = chooseVersions(image, mapping, region);
  expect(obscured[0].version).not.toBe(28);
  expect(obscured.some(candidate => candidate.version === 28)).toBe(true);
});


it("checkpoints a refined quadrant before a later recovery attempt can block", () => {
  const onSeal = vi.fn();
  const recovered = { seal: "first-recovered-chunk", code: { version: 28 } };
  recoverRefinedQrRegion.mockReturnValueOnce(recovered).mockImplementationOnce(() => {
    expect(onSeal).toHaveBeenCalledWith(recovered.seal);
    throw new Error("terminated during next quadrant");
  });
  const quadrants = [{ mapping: (x, y) => ({ x, y }),
    regions: Array.from({ length: 4 }, () => ({ x: 0, y: 0, width: 0.5, height: 0.5 })),
    versions: Array.from({ length: 4 }, () => [{ version: 28, score: 0.8 }]), codes: [] }];
  expect(() => refineQuadrants({}, quadrants, [], () => true, onSeal)).toThrow("terminated");
  expect(onSeal).toHaveBeenCalledTimes(1);
});

// Correcting by the physical 8.5/11 ratio alone would not remove camera
// perspective distortion. Interior points must follow the projective map,
// in every orientation, and a degenerate outline is not a usable page.
it("maps perspective-distorted paper in all four orientations and rejects a degenerate outline", () => {
  const project = (u, v) => ({
    x: (30 + 400 * u + 20 * v) / (1 + 0.2 * u + 0.3 * v),
    y: (40 + 15 * u + 550 * v) / (1 + 0.2 * u + 0.3 * v),
  });
  const quad = [project(0, 0), project(1, 0), project(1, 1), project(0, 1)];
  const orientations = [(u, v) => [u, v], (u, v) => [1 - v, u],
    (u, v) => [1 - u, 1 - v], (u, v) => [v, 1 - u]];
  for (const [orientation, rotate] of orientations.entries()) {
    const map = pageHomography(quad.map((_, i) => quad[(i + orientation) % 4]));
    expect(map).not.toBeNull();
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1], [.23, .71], [.5, .5], [.81, .19]]) {
      const actual = map(u, v), expected = project(...rotate(u, v));
      expect(actual.x).toBeCloseTo(expected.x, 8);
      expect(actual.y).toBeCloseTo(expected.y, 8);
    }
  }
  expect(pageHomography([{ x: 0, y: 0 }, { x: 1, y: 1 },
    { x: 2, y: 2 }, { x: 3, y: 3 }])).toBeNull();
});

// Approximate image aspect ratio is only a RANKING clue because camera
// perspective, curl and skew change the observed edge lengths. A4 and A3
// require separate trials despite having the same aspect ratio.
it("ranks distinct physical formats despite similar aspect ratios and bounds the shortlist", () => {
  const quad = (width, height) => [{ x: 0, y: 0 }, { x: width, y: 0 },
    { x: width, y: height }, { x: 0, y: height }];
  const a4 = { width: 595.28, height: 841.89 };
  const a3 = { width: 841.89, height: 1190.55 };
  const portrait = photoPageSizes({}, quad(700, 1000));
  expect(portrait).toHaveLength(4);
  expect(portrait.slice(0, 2)).toEqual(expect.arrayContaining([a4, a3]));
  expect(portrait.slice(2)).toEqual([{ width: 792, height: 1224 }, { width: 612, height: 792 }]);

  const landscape = photoPageSizes({}, quad(1000, 700));
  expect(landscape).toHaveLength(4);
  expect(landscape.slice(0, 2)).toEqual(expect.arrayContaining([
    { width: a4.height, height: a4.width }, { width: a3.height, height: a3.width },
  ]));
  expect(landscape.slice(2)).toEqual([{ width: 1224, height: 792 }, { width: 792, height: 612 }]);
  // A highly distorted ratio still gets its closest physical candidate.
  expect(photoPageSizes({}, quad(200, 1000))).toEqual([{ width: 612, height: 1008 }]);
  const bounds = { width: 500, height: 720 };
  expect(photoPageSizes({ bounds }, quad(1000, 700))).toEqual([bounds]);
});

// A solid graphic can hide every paper probe in a tile. Its near-black
// value is not a paper measurement: interpolating it into nearby exposed
// cells would turn pale QR ink into apparent white paper. Estimate only
// those covered tiles from nearby visible paper, keeping the original
// observations separate so one estimate cannot propagate across a page.
it("estimates only covered paper tiles with nearby measured evidence, without propagating estimates", () => {
  const tile = 6, width = 32 * tile, height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const col = Math.floor(x / tile), row = Math.floor(y / tile);
    const gray = col < 10 ? 130 : col <= 16 ? 20 : 220;
    const rgb = row === 5 && col === 5 ? [240, 0, 240] : [gray, gray, gray];
    data.set([...rgb, 255], (y * width + x) * 4);
  }
  const original = data.slice();
  const paperAt = paperBrightnessMap({ data, width, height },
    (u, v) => ({ x: u * width, y: v * height }));
  const at = (col, row = 16) => paperAt((col + 0.5) / 32, (row + 0.5) / 32);
  // Preserve the exposed shadow and bright paper beside the opaque strip.
  expect(at(9)).toBe(130);
  expect(at(17)).toBe(220);
  // Only the two covered columns within reach of each edge can be estimated.
  expect([at(10), at(11), at(15), at(16)]).toEqual([130, 130, 220, 220]);
  expect([at(12), at(13), at(14)]).toEqual([35, 35, 35]);
  // Bright colored glyphs must not raise the local paper estimate in shadow.
  expect(at(5, 5)).toBe(130);
  expect(paperAt.coveredTiles).toBe(4 * 32 + 1);
  expect(data).toEqual(original);
});

// Shadowed watermark ink can be below 175; calibrate to local paper and
// actual finder contrast instead of an absolute threshold. Antialiased
// foreground can be above the broad dark-text cutoff but below measured
// watermark ink. Even one missing probe must mark the module unknown,
// with missing-probe confidence for the bit/byte erasure recovery paths.
it.each([160, 240])("preserves pale module evidence on paper of luminance %i without guessing covered bits", paper => {
  const size = 21, cell = 10, width = size * cell, height = width;
  const data = new Uint8ClampedArray(width * height * 4).fill(paper);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const ink = Math.round(paper * .95), foreground = Math.round(paper * .8);
  const pixel = (x, y, rgb) => data.set([...rgb, 255], (y * width + x) * 4);
  const gray = value => [value, value, value];
  const paint = (row, col, rgb) => {
    for (let y = row * cell; y < (row + 1) * cell; y++)
      for (let x = col * cell; x < (col + 1) * cell; x++) pixel(x, y, rgb);
  };
  for (const [r, c] of [[0, 0], [0, 14], [14, 0]]) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      if (y === 0 || y === 6 || x === 0 || x === 6 ||
          (y >= 2 && y <= 4 && x >= 2 && x <= 4)) paint(r + y, c + x, gray(ink));
    }
  }
  paint(10, 10, gray(ink));
  paint(10, 12, gray(foreground));
  paint(10, 13, gray(40));
  paint(10, 14, [paper, 30, paper]);
  paint(11, 10, gray(ink));
  pixel(10 * cell + 2, 11 * cell + 2, gray(foreground));
  pixel(11 * cell + 2, 11 * cell + 2, gray(foreground));
  // Public timing cells can be reconstructed through opaque text, but
  // reconstruction must not turn the obscured samples into observed bits.
  paint(6, 9, gray(40));
  paint(6, 10, gray(40));
  const original = data.slice();
  const image = { data, width, height, paperAt: () => paper };
  const mapping = (u, v) => ({ x: u * width, y: v * height });
  const region = { x: 0, y: 0, width: 1, height: 1 };
  const result = sampledMatrix(image, mapping, region, 1, () => true);
  const at = (row, col) => {
    const i = row * size + col;
    return [result.bits[i], result.unknown[i], result.confidence[i]];
  };
  expect(result.size).toBe(size);
  expect(at(10, 10)).toEqual([1, 0, 0]);
  expect(at(10, 11)).toEqual([0, 0, 0]);
  for (const col of [12, 13, 14]) expect(at(10, col)).toEqual([0, 1, 9]);
  expect(at(11, 10)).toEqual([1, 1, 1]);
  expect(at(11, 11)).toEqual([0, 1, 1]);
  expect(at(6, 9)).toEqual([0, 1, 9]);
  expect(at(6, 10)).toEqual([1, 1, 9]);
  expect(data).toEqual(original);
  expect(sampledMatrix(image, mapping, region, 1, () => false)).toBeNull();
  expect(data).toEqual(original);
});

// A four-quadrant miss must not spend the separate single-code allowance.
// Both budgets are shared by all orientation/format/scale hypotheses.
it.each([false, true])("preserves independent deep refinement budgets (single first: %s)", singleFirst => {
  const singles = Array.from({ length: 4 }, () => hypothesis(singleFirst ? .95 : .7));
  const quadrants = Array.from({ length: 5 }, () => ({
    mapping: (x, y) => ({ x, y }),
    regions: Array.from({ length: 4 }, () => ({ x: 0, y: 0, width: .5, height: .5 })),
    versions: Array.from({ length: 4 }, () => [{ version: 28, score: .8 }]),
    codes: [], score: .8,
  }));
  const singleMaps = new Set(singles.flatMap(s => [s.mapping, s.fullMapping]));
  const attempts = [], onSeal = vi.fn(), acceptPayload = vi.fn(() => false);
  recoverRefinedQrRegion.mockImplementation((_image, mapping) => {
    attempts.push(singleMaps.has(mapping) ? "single" : "quadrant");
    return null;
  });
  expect(refinePage({}, singles, quadrants, [], () => true, onSeal, acceptPayload)).toEqual([]);
  const single = Array(16).fill("single"), quadrant = Array(36).fill("quadrant");
  expect(attempts).toEqual(singleFirst ? [...single, ...quadrant] : [...quadrant, ...single]);
  expect(onSeal).not.toHaveBeenCalled();
  expect(acceptPayload).not.toHaveBeenCalled();
});

it("still reaches the last single-code attempt after a complete quadrant miss", () => {
  const singles = Array.from({ length: 4 }, () => hypothesis(.7));
  const quadrants = Array.from({ length: 5 }, () => ({
    mapping: (x, y) => ({ x, y }),
    regions: Array.from({ length: 4 }, () => ({ x: 0, y: 0, width: .5, height: .5 })),
    versions: Array.from({ length: 4 }, () => [{ version: 28, score: .8 }]),
    codes: [], score: .8,
  }));
  const singleMaps = new Set(singles.flatMap(s => [s.mapping, s.fullMapping]));
  let singleAttempts = 0, quadrantAttempts = 0;
  const rejected = { seal: "rejected-refinement-fixture", code: { version: 28 } };
  const accepted = { seal: "accepted-refinement-fixture", code: { version: 27 } };
  recoverRefinedQrRegion.mockImplementation((_image, mapping) => {
    if (!singleMaps.has(mapping)) { quadrantAttempts++; return null; }
    singleAttempts++;
    return singleAttempts === 1 ? rejected : singleAttempts === 16 ? accepted : null;
  });
  const acceptPayload = vi.fn(seal => seal === accepted.seal);
  expect(refinePage({}, singles, quadrants, [], () => true, vi.fn(), acceptPayload)).toEqual([accepted]);
  expect(quadrantAttempts).toBe(36);
  expect(singleAttempts).toBe(16);
  expect(acceptPayload.mock.calls).toEqual([[rejected.seal], [accepted.seal]]);
});

it("shares the quadrant limit across hypotheses without checkpointing duplicate seals", () => {
  const existing = { seal: "already-checkpointed-fixture", code: { version: 28 } };
  const quadrants = Array.from({ length: 3 }, () => ({
    mapping: (x, y) => ({ x, y }),
    regions: Array.from({ length: 4 }, () => ({ x: 0, y: 0, width: .5, height: .5 })),
    versions: Array.from({ length: 4 }, () => [{ version: 28, score: .8 }]),
    codes: [], score: .8,
  }));
  const attempts = [], onSeal = vi.fn();
  recoverRefinedQrRegion.mockImplementation((_image, mapping) => {
    const index = quadrants.findIndex(q => q.mapping === mapping);
    attempts.push(index);
    return index === 0 ? existing : null;
  });
  expect(refinePage({}, [], quadrants, [existing], () => true, onSeal, () => true)).toEqual([existing]);
  expect(attempts).toEqual([...Array(4).fill(0), ...Array(32).fill(1)]);
  expect(onSeal).not.toHaveBeenCalled();
});

// Missing/ambiguous version-field pixels spend the same BCH allowance as
// wrong bits. Covered fields cannot promote an unsupported version. Either
// of the two independently printed copies may supply sufficient evidence.
it("requires one public version field within the three-bit error allowance", () => {
  const version = 7, size = 45, cell = 6, width = size * cell;
  const region = { x: 0, y: 0, width: 1, height: 1 };
  const mapping = (u, v) => ({ x: u * width, y: v * width });
  // Standard QR version 7 BCH field (0x07c94), independent of the encoder.
  const word = 0x07c94;
  const evidence = (first, second) => {
    const data = new Uint8ClampedArray(width * width * 4).fill(245);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const paint = (row, col, gray) => {
      for (let y = row * cell; y < (row + 1) * cell; y++) {
        for (let x = col * cell; x < (col + 1) * cell; x++) {
          data.set([gray, gray, gray, 255], (y * width + x) * 4);
        }
      }
    };
    for (const [r, c] of [[0, size - 7], [size - 7, 0]]) {
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
        const dark = y === 0 || y === 6 || x === 0 || x === 6 ||
          (y >= 2 && y <= 4 && x >= 2 && x <= 4);
        paint(r + y, c + x, dark ? 205 : 245);
      }
    }
    for (let i = 0; i < 18; i++) {
      const row = Math.floor(i / 3), col = size - 11 + i % 3;
      const bit = Boolean((word >>> i) & 1);
      for (const [copy, defects] of [first, second].entries()) {
        const defect = defects[i];
        const gray = defect === "covered" ? 25 : defect === "ambiguous" ? 225 :
          (defect === "wrong" ? !bit : bit) ? 205 : 245;
        paint(copy ? col : row, copy ? row : col, gray);
      }
    }
    const before = data.slice();
    const matched = versionPatternMatches({ data, width, height: width }, mapping, region, version);
    expect(data).toEqual(before);
    return matched;
  };
  const covered = Array(18).fill("covered");
  expect(evidence([], [])).toBe(true);
  expect(evidence(covered, [])).toBe(true);
  expect(evidence([], covered)).toBe(true);
  const three = ["wrong", "covered", "ambiguous"];
  expect(evidence(three, covered)).toBe(true);
  expect(evidence(covered, three)).toBe(true);
  for (const defect of ["wrong", "covered", "ambiguous"]) {
    const four = [...three, defect];
    expect(evidence(four, four)).toBe(false);
    expect(evidence(Array(4).fill(defect), covered)).toBe(false);
    expect(evidence(covered, Array(4).fill(defect))).toBe(false);
  }
  expect(evidence(covered, covered)).toBe(false);
});

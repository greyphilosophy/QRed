// A bounded working copy makes rectangular printed QR modules square before
// locating their own public patterns.
import { locatePaper, pageHomography } from "./paperGeometry.js";
import { pageWatermarkRegions } from "./watermarkLayout.js";
import { recoverShadowedGrid } from "./shadowedModules.js";
import { recoverAdaptiveGrid } from "./adaptiveGrid.js";
import { bentModuleGrid } from "./bentModuleGrid.js";
import { curvedPaperMapping } from "./curvedPaper.js";
import { estimatePaperColor } from "./paperColor.js";
import { normalizeWatermarkLuminance } from "./watermarkFilter.js";
import { classifyExposedModules } from "./exposedModuleSamples.js";
import { readRectifiedQrVersion } from "./rectifiedQrVersion.js";
import { refineQrModuleGrid } from "./qrAlignmentRefinement.js";
import { recoverSampledQrMatrix } from "./pageAlignedRecovery.js";
import { collectModuleSamples, classifyModuleSamples, classifyLocalModuleSamples,
  measureLocalModuleContrast, sharpenModuleLuminance } from "./rectifiedModuleSamples.js";

const MAX_NATIVE_SAMPLE_PIXELS = 12_000_000;
const SIDE = 900, BORDER = 0.04, INTERIOR = 1 - 2 * BORDER;
// A version 7 finder reaches furthest inward with a 36px border, 26px of
// search, (3.5 + 3 × 1.03) modules at 18.4px and a 1px smoothing neighbor.
// The resulting 185px depend on full 32px normalization tiles at both edges.
const FINDER_REACH = 185, NEAR_END = 224, FAR_START = 672;
const FINDERS = [[0, 0], [1, 0], [0, 1]];
const SMOOTHED_DEVIATION = 3;
const finderDark = (row, col) => row === 0 || col === 0 || row === 6 || col === 6 ||
  (row >= 2 && row <= 4 && col >= 2 && col <= 4);

function rectifiedImage(image, mapping, region) {
  const toPhoto = (x, y) => mapping(
    region.x + region.width * ((x + 0.5) / SIDE - BORDER) / INTERIOR,
    region.y + region.height * ((y + 0.5) / SIDE - BORDER) / INTERIOR);
  const data = new Uint8ClampedArray(SIDE * SIDE * 4).fill(255);
  const project = (left, top, right, bottom) => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const p = toPhoto(x, y), xx = Math.floor(p.x), yy = Math.floor(p.y);
      if (xx < 0 || yy < 0 || xx + 1 >= image.width || yy + 1 >= image.height) continue;
      const dx = p.x - xx, dy = p.y - yy, input = (yy * image.width + xx) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const at = offset => image.data[offset + channel];
        data[(y * SIDE + x) * 4 + channel] =
          (at(input) * (1 - dx) + at(input + 4) * dx) * (1 - dy) +
          (at(input + image.width * 4) * (1 - dx) + at(input + image.width * 4 + 4) * dx) * dy;
      }
    }
  };
  project(0, 0, NEAR_END, NEAR_END);
  project(FAR_START, 0, SIDE, NEAR_END);
  project(0, FAR_START, NEAR_END, SIDE);
  const gray = normalizeWatermarkLuminance(data, SIDE, SIDE);
  const complete = () => {
    project(NEAR_END, 0, FAR_START, NEAR_END);
    project(0, NEAR_END, SIDE, FAR_START);
    project(NEAR_END, FAR_START, SIDE, SIDE);
    gray.set(normalizeWatermarkLuminance(data, SIDE, SIDE));
  };
  return { data, width: SIDE, height: SIDE, toPhoto, gray, complete };
}

// Standard deviation is at most half the range. The smoother averages
// exposed values only, and the more tolerant search still requires σ > 3.
function hasFinderContrast(gray, right, bottom) {
  const left = right ? SIDE - FINDER_REACH : 0, top = bottom ? SIDE - FINDER_REACH : 0;
  let low = 255, high = 0;
  for (let y = top; y < top + FINDER_REACH; y++) for (let x = left; x < left + FINDER_REACH; x++) {
    const value = gray[y * SIDE + x];
    if (value < 160) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
    if (high - low > 2 * SMOOTHED_DEVIATION) return true;
  }
  return false;
}

function findCorners(gray, minDeviation = 5) {
  const score = (cx, cy, pitch) => {
    let sum = 0, square = 0, pattern = 0, cross = 0, count = 0;
    for (let row = 0; row < 7; row++) for (let col = 0; col < 7; col++) {
      const x = Math.round(cx + (col - 3) * pitch), y = Math.round(cy + (row - 3) * pitch);
      if (x < 0 || y < 0 || x >= SIDE || y >= SIDE) return -1;
      const value = gray[y * SIDE + x];
      if (value < 160) continue;
      const expected = finderDark(row, col) ? -1 : 1;
      sum += value; square += value * value; pattern += expected;
      cross += value * expected; count++;
    }
    const variance = square - sum * sum / count;
    return count >= 40 && variance > minDeviation ** 2 * count
      ? (cross - sum * pattern / count) / Math.sqrt(variance * (count - pattern * pattern / count)) : -1;
  };
  return FINDERS.map(([right, bottom]) => {
    let best = { score: -1 };
    for (let version = 7; version <= 40; version++) {
      const pitch = SIDE * INTERIOR / (17 + 4 * version);
      const x = right ? SIDE * (1 - BORDER) - 3.5 * pitch : SIDE * BORDER + 3.5 * pitch;
      const y = bottom ? SIDE * (1 - BORDER) - 3.5 * pitch : SIDE * BORDER + 3.5 * pitch;
      for (let dy = -24; dy <= 24; dy += 3) for (let dx = -24; dx <= 24; dx += 3) {
        const value = score(x + dx, y + dy, pitch);
        if (value > best.score) best = { score: value, x: x + dx, y: y + dy, pitch };
      }
    }
    const seed = best;
    for (let dy = -2; dy <= 2; dy += 0.5) for (let dx = -2; dx <= 2; dx += 0.5)
      for (const scale of [0.97, 0.985, 1, 1.015, 1.03]) {
        const value = score(seed.x + dx, seed.y + dy, seed.pitch * scale);
        if (value > best.score) best = {
          score: value, x: seed.x + dx, y: seed.y + dy, pitch: seed.pitch * scale,
        };
      }
    return best;
  });
}

// Average exposed pixels only around the three possible finder/field pairs.
function smoothFinderPatches(gray) {
  const smooth = gray.slice();
  const extent = SIDE / 3;
  for (const [left, top] of [[0, 0], [SIDE - extent, 0], [0, SIDE - extent]]) {
    for (let y = top + 1; y < top + extent - 1; y++) for (let x = left + 1; x < left + extent - 1; x++) {
      let sum = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const value = gray[(y + dy) * SIDE + x + dx];
        if (value > 205) { sum += value; count++; }
      }
      smooth[y * SIDE + x] = count ? Math.round(sum / count) : 0;
    }
  }
  return smooth;
}

// Two visible corners of a rectified square determine a search origin.
// Only the independently located alignment patterns define the final grid.
function twoFinderSearch(gray) {
  const corners = findCorners(gray, SMOOTHED_DEVIATION);
  const measured = corners.filter(p => p.score >= .8);
  if (measured.length < 2) return null;
  if (measured.length === 2) {
    const [a, b] = measured, dx = b.x - a.x, dy = b.y - a.y;
    const index = corners.findIndex(p => p.score < .8);
    const point = [
      { x: a.x + (dx - dy) / 2, y: a.y + (dy + dx) / 2 },
      { x: a.x + dy, y: a.y - dx },
      { x: a.x - dy, y: a.y + dx },
    ][index];
    corners[index] = { ...point, pitch: (a.pitch + b.pitch) / 2, score: 0 };
  }
  return corners;
}

function locateGrid({ gray, complete }, shouldContinue) {
  if (FINDERS.filter(([right, bottom]) => hasFinderContrast(gray, right, bottom)).length < 2) return null;
  const initial = findCorners(gray);
  const direct = initial.some(p => p.score >= .8) && initial.every(p => p.score >= .70);
  let smoothedCorners;
  if (!direct) {
    if (!shouldContinue()) return null;
    smoothedCorners = twoFinderSearch(smoothFinderPatches(gray));
    if (!smoothedCorners) return null;
  }
  if (!shouldContinue()) return null;
  complete();
  const consistent = (corners, version) => corners.every(p =>
    Math.abs(p.pitch * (17 + 4 * version) / (SIDE * INTERIOR) - 1) <= .15);
  if (direct) {
    const version = readRectifiedQrVersion(gray, SIDE, initial);
    if (!version) return null;
    if (initial.every(p => p.score >= .8) || consistent(initial, version))
      return { corners: initial, version, smoothed: false };
  }
  if (!shouldContinue()) return null;
  const smooth = smoothFinderPatches(gray);
  const corners = smoothedCorners ?? twoFinderSearch(smooth);
  const version = corners && readRectifiedQrVersion(smooth, SIDE, corners);
  return version && consistent(corners, version) ? { corners, version, smoothed: true } : null;
}

function measuredThreshold(gray, corners) {
  const dark = [], light = [];
  for (const p of corners) for (let row = 0; row < 7; row++) for (let col = 0; col < 7; col++) {
    const x = Math.round(p.x + (col - 3) * p.pitch), y = Math.round(p.y + (row - 3) * p.pitch);
    const value = gray[y * SIDE + x];
    if (value >= 160) (finderDark(row, col) ? dark : light).push(value);
  }
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return Math.round((median(dark) + median(light)) / 2);
}

function recoverObservations(observations, photoMap, version, thresholds, shouldContinue) {
  for (const threshold of thresholds) for (const foreground of [160, 180]) {
    if (!shouldContinue()) return null;
    const sampled = classifyModuleSamples(observations, threshold, foreground);
    const recovered = recoverSampledQrMatrix(sampled, photoMap, version,
      { allowSingleBitError: true, allowRankedErasures: false });
    if (recovered) return recovered;
  }
  for (const radius of [8, 12]) {
    if (!shouldContinue()) return null;
    const contrast = measureLocalModuleContrast(observations, { radius, shouldContinue });
    if (!contrast) return null;
    for (const thresholdFraction of radius === 8 ? [0.5] : [0.5, 0.4]) {
      const local = classifyLocalModuleSamples(observations,
        { contrast, thresholdFraction, shouldContinue });
      if (!local || !shouldContinue()) return null;
      const recovered = recoverSampledQrMatrix(local, photoMap, version,
        { allowSingleBitError: true, allowRankedErasures: false });
      if (recovered) return recovered;
    }
  }
  return null;
}

function recoverExposed(image, moduleMap, version, shouldContinue, inner = false) {
  const raw = collectModuleSamples(image.data, image.width, image.height, moduleMap, version, { inner });
  const exposed = classifyExposedModules(raw, shouldContinue, { inner });
  if (!exposed || !shouldContinue()) return null;
  return recoverSampledQrMatrix(exposed, moduleMap, version, { bitReliability: exposed.reliability, shouldContinue });
}

export function createRectifiedSealScanner(source, { pageMapping = null, onMapping, regions, preparation } = {}) {
  if (preparation && preparation.source !== source) {
    throw new Error("Photo scan preparation belongs to another image.");
  }
  let image = null, mapping = pageMapping;
  let originalGray = null, sharpenedGray = null;
  let lastAssessment = { status: "untried", reason: "not-started" };
  let hadCandidate = false, hadSampling = false;
  const prepared = new Map();
  const candidates = regions ?? [{ marginPoints: 54 }, { marginPoints: 36 }, { legacy: true }]
    .map(profile => pageWatermarkRegions(1, undefined, profile)[0]);

  function prepare(region, shouldContinue) {
    if (prepared.has(region)) return prepared.get(region);
    const working = rectifiedImage(image, mapping, region);
    const { gray } = working;
    const located = locateGrid(working, shouldContinue);
    if (!located) {
      if (shouldContinue()) prepared.set(region, null);
      return null;
    }
    const { version, corners, smoothed } = located;
    const strong = corners.filter(p => p.score >= .8).length;
    const size = 17 + 4 * version, [tl, tr, bl] = corners;
    const gridMap = (u, v) => ({
      x: tl.x + (u * size - 3.5) * (tr.x - tl.x) / (size - 7) + (v * size - 3.5) * (bl.x - tl.x) / (size - 7),
      y: tl.y + (u * size - 3.5) * (tr.y - tl.y) / (size - 7) + (v * size - 3.5) * (bl.y - tl.y) / (size - 7),
    });
    const thresholds = [...new Set([230, measuredThreshold(gray, corners.filter(p => p.score > 0))])];
    const candidate = { working, gray, version, gridMap, thresholds, smoothed, nativeFirst: smoothed || strong < 3,
      needsAlignmentEvidence: strong < 2, triedAdaptive: false, triedExposed: false, triedShadow: false, bentRadius: null };
    prepared.set(region, candidate);
    return candidate;
  }

  function run({ shouldContinue, searchRadius = 39 }) {
    if (!shouldContinue() || source.width < 160 || source.height < 160) return null;
    if (!image) {
      if (preparation && !mapping) {
        const observed = preparation.paper(shouldContinue);
        if (observed.status === "interrupted") return null;
        image = observed.image;
        mapping = observed.mapping;
      } else {
        image = { data: source.data, width: source.width, height: source.height,
          paperColor: estimatePaperColor(source) };
        if (!mapping) {
          const quad = locatePaper(image);
          mapping = quad && pageHomography(quad);
        }
      }
      onMapping?.(mapping);
    }
    if (!mapping) return null;
    for (const region of candidates) {
      if (!shouldContinue()) break;
      const candidate = prepare(region, shouldContinue);
      if (!candidate) continue;
      hadCandidate = true;
      const { working, gray, version, gridMap, thresholds } = candidate;
      for (const foregroundRobust of [true, false]) {
        if (!shouldContinue()) break;
        const grid = refineQrModuleGrid(working, gridMap, { x: 0, y: 0, width: 1, height: 1 },
          version, { foregroundRobust, searchRadius, shouldContinue, measuredFinders: foregroundRobust && !candidate.smoothed });
        if (candidate.smoothed && (!grid || grid.quality < .8)) continue;
        if (foregroundRobust && grid?.bendAnchors && grid.quality >= .5 &&
            (candidate.needsAlignmentEvidence || grid.quality < .66)) {
          hadSampling = true;
          const bent = bentModuleGrid(grid.bendAnchors, working.toPhoto, 17 + 4 * version, shouldContinue);
          const recovered = recoverShadowedGrid(image, bent, version, shouldContinue);
          if (recovered) return recovered;
        }
        if (candidate.needsAlignmentEvidence || !grid || grid.quality < 0.66) continue;
        hadSampling = true;
        const maps = grid.finderModuleMap ? [grid.finderModuleMap, grid.moduleMap] : [grid.moduleMap];
        for (const moduleMap of maps) {
          if (!shouldContinue()) return null;
          const photoMap = (col, row) => {
            const p = moduleMap(col, row);
            return working.toPhoto(p.x, p.y);
          };
          const tryAdaptive = () => {
            if (candidate.triedAdaptive || !shouldContinue()) return null;
            const result = recoverAdaptiveGrid(image, photoMap, version, shouldContinue);
            if (!result && shouldContinue()) candidate.triedAdaptive = true;
            return result;
          };
          const tryNativeContrast = () => {
            if (!foregroundRobust || grid.quality < .8 || !shouldContinue()) return null;
            if (candidate.smoothed) {
              const result = tryAdaptive();
              if (result || !shouldContinue()) return result;
            }
            if (!candidate.triedExposed) {
              const recovered = recoverExposed(image, photoMap, version, shouldContinue);
              if (recovered || !shouldContinue()) return recovered;
              candidate.triedExposed = true;
            }
            if (grid.bendAnchors && candidate.bentRadius !== searchRadius) {
              const bent = bentModuleGrid(grid.bendAnchors, working.toPhoto, 17 + 4 * version, shouldContinue);
              if (bent && shouldContinue()) {
                const recovered = recoverExposed(image, bent, version, shouldContinue, true)
                  || recoverShadowedGrid(image, bent, version, shouldContinue);
                if (recovered || !shouldContinue()) return recovered;
                candidate.bentRadius = searchRadius;
              }
            }
            if (!candidate.triedShadow && shouldContinue()) {
              const recovered = recoverShadowedGrid(image, photoMap, version, shouldContinue);
              if (recovered || !shouldContinue()) return recovered;
              candidate.triedShadow = true;
            }
            return tryAdaptive();
          };
          if (candidate.nativeFirst) {
            const result = tryNativeContrast();
            if (result) return result;
          }
          if (!shouldContinue()) return null;
          const observations = collectModuleSamples(gray, SIDE, SIDE, moduleMap, version);
          const recovered = recoverObservations(observations, photoMap, version, thresholds, shouldContinue);
          if (recovered) return recovered;
          if (!shouldContinue()) return null;
          if (image.width * image.height > MAX_NATIVE_SAMPLE_PIXELS) continue;
          originalGray ??= normalizeWatermarkLuminance(image.data, image.width, image.height);
          if (!shouldContinue()) return null;
          const native = collectModuleSamples(originalGray, image.width, image.height, photoMap, version);
          const nativeRecovered = recoverObservations(native, photoMap, version, thresholds, shouldContinue);
          if (nativeRecovered) return nativeRecovered;
          if (!shouldContinue()) return null;
          sharpenedGray ??= sharpenModuleLuminance(originalGray, image.width, image.height, { shouldContinue });
          if (!sharpenedGray || !shouldContinue()) return null;
          const sharp = collectModuleSamples(sharpenedGray, image.width, image.height, photoMap, version);
          const sharpRecovered = recoverObservations(sharp, photoMap, version, thresholds, shouldContinue);
          if (sharpRecovered) return sharpRecovered;
          if (!candidate.nativeFirst) {
            const result = tryNativeContrast();
            if (result) return result;
          }
        }
      }
    }
    return null;
  }

  function scan({ shouldContinue = () => true, ...options } = {}) {
    let cancelled = false;
    const continuing = () => { cancelled ||= !shouldContinue(); return !cancelled; };
    hadCandidate = false; hadSampling = false;
    const result = run({ ...options, shouldContinue: continuing });
    lastAssessment = result ? { status: "recovered", reason: "recovered" }
      : cancelled ? { status: "interrupted", reason: "deadline" }
      : !mapping ? { status: "unavailable", reason: "no-page" }
      : !hadCandidate ? { status: "unavailable", reason: "no-grid" }
      : { status: "miss", reason: hadSampling ? "sampling-miss" : "alignment-miss" };
    return result;
  }
  scan.assessment = () => ({ ...lastAssessment });
  return scan;
}

// One-off callers keep the original API and do not share request state.
export function scanRectifiedSeal(image, options) {
  return createRectifiedSealScanner(image)(options);
}

export function prepareCurvedPageScan(image, straightMapping, shouldContinue, { preparation } = {}) {
  if (preparation && preparation.source !== image) {
    throw new Error("Photo scan preparation belongs to another image.");
  }
  if (image.width < 160 || image.height < 160 || !shouldContinue()) return null;
  const observed = preparation?.curved(shouldContinue);
  const curved = preparation ? observed.status === "ready" && observed.mapping
    : curvedPaperMapping(image, shouldContinue);
  if (!curved) return null;
  const outline = [[0, 0], [.5, 0], [1, 0], [1, .5], [1, 1], [.5, 1], [0, 1], [0, .5]];
  const preferred = !straightMapping || outline.some(([u, v]) => {
    const a = straightMapping(u, v), b = curved(u, v);
    return Math.hypot((a.x - b.x) / image.width, (a.y - b.y) / image.height) > .025;
  });
  return { preferred, scan: createRectifiedSealScanner(image, { pageMapping: curved, preparation }) };
}

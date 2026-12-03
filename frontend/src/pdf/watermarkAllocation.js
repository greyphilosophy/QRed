import ECLevel from "qrcode/lib/core/error-correction-level";
import { qredPayloadCapacity } from "../qredQr.js";
import { chunkHeaderBytes } from "../sealFormat.js";
import { inspectPageSealEnvelope } from "../sealRepacking.js";
import { MIN_WATERMARK_MODULE_SIZE } from "./watermarkPlacement.js";

const PARTS = 4, MIN_VERSION = 7, MAX_VERSION = 40;
const MAX_CANDIDATES = 2, MAX_VERSION_STEPS = 8;
const capacity = version => qredPayloadCapacity(version, ECLevel.H);
function versionFor(payloadBytes) {
  for (let version = 1; version <= MAX_VERSION; version++) if (payloadBytes <= capacity(version)) return version;
  return null;
}

function balancedLengths(total) {
  return Array.from({ length: PARTS }, (_, index) => {
    const size = Math.ceil(total / (PARTS - index)); total -= size; return size;
  });
}

// These weights only rank places to put additional bytes. They are neither
// probabilities nor estimates of an error-correction budget. Broad graphics
// receive more weight than thin ink; every proposed candidate must be decoded.
function recipientWeights(obstruction) {
  if (obstruction === undefined) return [1, 1, 1, 1];
  if (!Array.isArray(obstruction) || obstruction.length !== PARTS || obstruction.some(item =>
    !item || [item.inkCoverage, item.obstructionRisk].some(value =>
      !Number.isFinite(value) || value < 0 || value > 1))) {
    throw new Error("Invalid watermark obstruction measurements");
  }
  return obstruction.map(item => 1 / (1 + item.inkCoverage + 2 * item.obstructionRisk));
}

// Proportional allocation with integer rounding and capacity saturation.
// Equal observations retain the balanced allocation. A saturated recipient
// gives its remaining share to other quadrants without losing any bytes.
function distribute(extra, lengths, recipients, limits, weights) {
  while (extra > 0) {
    const active = recipients.filter(index => lengths[index] < limits[index]);
    if (!active.length) break;
    const totalWeight = active.reduce((sum, index) => sum + weights[index], 0);
    const shares = active.map(index => ({ index,
      wanted: extra * weights[index] / totalWeight, room: limits[index] - lengths[index] }));
    const saturated = shares.filter(share => share.wanted >= share.room);
    if (saturated.length) {
      for (const { index, room } of saturated) { lengths[index] += room; extra -= room; }
      continue;
    }
    for (const { index, wanted } of shares) {
      const added = Math.floor(wanted); lengths[index] += added; extra -= added;
    }
    shares.sort((a, b) => (b.wanted % 1) - (a.wanted % 1) || a.index - b.index);
    // Without saturation the unassigned rounding remainder is smaller than
    // the active set and each recipient has at least one spare byte.
    for (const { index } of shares) {
      if (!extra) break;
      lengths[index]++; extra--;
    }
  }
  return extra;
}

// failedParts describes the actual four-H clean/softened preflight. A source
// with another carrier count refers to its balanced four-part presentation;
// an existing four-part carrier retains its current lengths. Measurements of
// the original page guide allocation, while observed failures determine which
// parts may shrink. Neither a source map nor byte capacity can accept a seal.
export async function watermarkAllocationCandidates(seals, {
  boxes, failedParts, obstruction, maxCandidates = 2, versionSteps = [1, 2],
} = {}) {
  if (!Array.isArray(failedParts) || failedParts.some(index => !Number.isInteger(index) || index < 0 || index >= PARTS)) {
    throw new Error("Invalid failed quadrant indexes");
  }
  if (!Array.isArray(boxes) || boxes.length !== PARTS || boxes.some(box =>
    !box || !Number.isFinite(box.width) || !Number.isFinite(box.height) || box.width <= 0 || box.height <= 0)) {
    throw new Error("Expected four physical watermark boxes");
  }
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > MAX_CANDIDATES ||
      !Array.isArray(versionSteps) || versionSteps.length > MAX_VERSION_STEPS ||
      versionSteps.some(step => !Number.isInteger(step) || step < 1 || step > MAX_VERSION - MIN_VERSION)) {
    throw new Error("Invalid bounded watermark allocation search");
  }
  const weights = recipientWeights(obstruction), failed = new Set(failedParts);
  if (!failed.size || failed.size === PARTS) return [];
  const info = await inspectPageSealEnvelope(seals), header = chunkHeaderBytes(info.version);
  const baseline = info.partLengths.length === PARTS ? info.partLengths : balancedLengths(info.envelopeBytes);
  const baselineVersions = baseline.map(length => versionFor(length + header));
  if (baselineVersions.some(version => version === null)) return [];
  const maximumVersions = boxes.map(box => Math.min(MAX_VERSION,
    Math.floor((Math.min(box.width, box.height) / MIN_WATERMARK_MODULE_SIZE - 17) / 4)));
  if (maximumVersions.some(version => version < MIN_VERSION)) return [];
  const recipients = [0, 1, 2, 3].filter(index => !failed.has(index));
  if (recipients.some(index => baselineVersions[index] > maximumVersions[index])) return [];
  // Existing unequal carriers can have a recipient below MIN_VERSION. Its
  // allowed growth comes from its actual starting grid and physical limit.
  const maximumGrowth = Math.max(...recipients.map(index => maximumVersions[index] - baselineVersions[index]));
  const candidates = [], seen = new Set();
  for (const step of new Set(versionSteps)) {
    const partLengths = [...baseline];
    let supported = true;
    for (const index of failed) {
      const target = Math.min(baselineVersions[index] - step, maximumVersions[index]);
      if (target < MIN_VERSION) { supported = false; break; }
      partLengths[index] = Math.min(partLengths[index], capacity(target) - header);
    }
    if (!supported || partLengths.some(length => length < 1)) continue;
    let extra = info.envelopeBytes - partLengths.reduce((sum, length) => sum + length, 0);
    // Use spare bytes inside the existing recipient grids first. Only then
    // consider successively larger grids, avoiding unnecessary density jumps.
    for (let growth = 0; extra && growth <= maximumGrowth; growth++) {
      const limits = baselineVersions.map((version, index) =>
        capacity(Math.min(maximumVersions[index], version + growth)) - header);
      extra = distribute(extra, partLengths, recipients, limits, weights);
    }
    if (extra) continue;
    const payloadBytes = partLengths.map(length => length + header), versions = payloadBytes.map(versionFor);
    if (versions.some((version, index) => version < MIN_VERSION || version > maximumVersions[index])) continue;
    const key = partLengths.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ seals: info.repack(partLengths), partLengths, payloadBytes, versions,
      errorCorrectionLevel: "H", versionStep: step,
      moduleSizes: boxes.map((box, index) => Math.min(box.width, box.height) / (17 + versions[index] * 4)) });
    if (candidates.length >= maxCandidates) break;
  }
  return candidates;
}

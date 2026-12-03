// Experimental only: no production planner or scanner imports this module.
// Run through vite-node/Vitest, as with the other optical experiment helpers.
import ECLevel from "qrcode/lib/core/error-correction-level";
import { qredPayloadCapacity } from "../../src/qredQr.js";
import { repackPageSeals } from "../../src/sealRepacking.js";
import { bytesEqual, chunkHeaderBytes, concatenate, decodeTransport, encodeChunk,
  qrPayloadBytes, sealString } from "../../src/sealFormat.js";
import { MIN_WATERMARK_MODULE_SIZE } from "../../src/pdf/watermarkPlacement.js";

const PARTS = 4;
const MAX_CANDIDATES = 8;

export function highCapacity(version) {
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new Error("Invalid QR version");
  return qredPayloadCapacity(version, ECLevel.H);
}

export function highVersion(payloadBytes) {
  if (!Number.isInteger(payloadBytes) || payloadBytes < 1) throw new Error("Invalid QR payload length");
  for (let version = 1; version <= 40; version++) if (payloadBytes <= highCapacity(version)) return version;
  throw new Error("Experimental allocation exceeds H-level QR capacity");
}

// Reuse the production completeness, identity, digest, carrier and PDF-page
// checks. Reconstruct from its validated output instead of duplicating them.
export async function inspectPageEnvelope(seals) {
  const balancedSeals = await repackPageSeals(seals, PARTS);
  const chunks = balancedSeals.map(seal => decodeTransport(qrPayloadBytes(seal)));
  return {
    envelope: concatenate(chunks.map(chunk => chunk.data)),
    version: chunks[0].version,
    digest: chunks[0].digest.slice(),
    bootstrap: balancedSeals[0].split("#")[0],
    equalPartLengths: chunks.map(chunk => chunk.data.length),
    balancedSeals,
  };
}

function validateLengths(info, partLengths) {
  if (!Array.isArray(partLengths) || partLengths.length !== PARTS ||
      partLengths.some(length => !Number.isSafeInteger(length) || length < 1) ||
      partLengths.reduce((total, length) => total + length, 0) !== info.envelope.length) {
    throw new Error("Expected four positive lengths covering the exact page envelope");
  }
  const header = chunkHeaderBytes(info.version);
  partLengths.forEach(length => highVersion(length + header));
}

function repackValidated(info, partLengths) {
  validateLengths(info, partLengths);
  let offset = 0;
  return partLengths.map((length, index) => {
    const data = info.envelope.subarray(offset, offset + length);
    offset += length;
    return sealString(encodeChunk(info.digest, index, PARTS, data, info.version), info.bootstrap);
  });
}

export async function repackPageSealsUnequally(seals, partLengths) {
  return repackValidated(await inspectPageEnvelope(seals), partLengths);
}

// Water-fill only the readable recipients. Clamping saturated recipients
// preserves the physical module-size limit without dropping any source byte.
function distribute(total, recipients, limits) {
  const assigned = new Map();
  let pending = [...recipients], remaining = total;
  while (pending.length) {
    const saturated = pending.filter(index => limits[index] < Math.ceil(remaining / pending.length));
    if (!saturated.length) {
      pending.forEach((index, position) => {
        const length = Math.ceil(remaining / (pending.length - position));
        assigned.set(index, length); remaining -= length;
      });
      break;
    }
    for (const index of saturated) {
      assigned.set(index, limits[index]); remaining -= limits[index];
    }
    pending = pending.filter(index => !assigned.has(index));
  }
  return remaining === 0 ? assigned : null;
}

// The failed indexes must come from the balanced H candidate's actual clean
// AND softened full-page preflight. The original page's ink area is no oracle.
// The default proposes at most three version-boundary reallocations; wider
// optical probes may explicitly request up to eight. It never changes ink,
// layout, ECC, reader budgets, transport version, or signed envelope bytes.
export async function quadrantAllocationCandidates(seals, {
  failedParts, boxes, versionSteps = [1, 2, 3], maxCandidates = 3,
  minVersion = 7, maxVersion = 40,
} = {}) {
  if (!Array.isArray(failedParts) || failedParts.some(index => !Number.isInteger(index) || index < 0 || index >= PARTS)) {
    throw new Error("Invalid failed quadrant indexes");
  }
  if (!Array.isArray(boxes) || boxes.length !== PARTS || boxes.some(box =>
    !box || !Number.isFinite(box.width) || !Number.isFinite(box.height) || box.width <= 0 || box.height <= 0)) {
    throw new Error("Expected four physical watermark boxes");
  }
  if (!Number.isInteger(minVersion) || !Number.isInteger(maxVersion) ||
      minVersion < 7 || maxVersion > 40 || minVersion > maxVersion ||
      !Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > MAX_CANDIDATES ||
      !Array.isArray(versionSteps) || versionSteps.length > MAX_CANDIDATES ||
      versionSteps.some(step => !Number.isInteger(step) || step < 1 || step > 33)) {
    throw new Error("Invalid bounded experimental search");
  }
  const failed = new Set(failedParts);
  if (!failed.size || failed.size === PARTS) return [];
  const info = await inspectPageEnvelope(seals), header = chunkHeaderBytes(info.version);
  const baselineVersions = info.equalPartLengths.map(length => highVersion(length + header));
  const maximumVersions = boxes.map(box => Math.min(maxVersion,
    Math.floor((Math.min(box.width, box.height) / MIN_WATERMARK_MODULE_SIZE - 17) / 4)));
  if (maximumVersions.some(version => version < minVersion)) return [];
  const limits = maximumVersions.map(version => highCapacity(version) - header);
  const recipients = [0, 1, 2, 3].filter(index => !failed.has(index));
  const candidates = [], seen = new Set();
  for (const step of [...new Set(versionSteps)]) {
    const partLengths = [...info.equalPartLengths];
    let supported = true;
    for (const index of failed) {
      const targetVersion = Math.min(baselineVersions[index] - step, maximumVersions[index]);
      if (targetVersion < minVersion) { supported = false; break; }
      partLengths[index] = Math.min(partLengths[index], highCapacity(targetVersion) - header);
    }
    if (!supported) continue;
    const remaining = info.envelope.length - [...failed].reduce((sum, index) => sum + partLengths[index], 0);
    const allocation = distribute(remaining, recipients, limits);
    if (!allocation) continue;
    for (const [index, length] of allocation) partLengths[index] = length;
    const payloadBytes = partLengths.map(length => length + header);
    const versions = payloadBytes.map(highVersion);
    if (versions.some((version, index) => version < minVersion || version > maximumVersions[index])) continue;
    const key = partLengths.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ partLengths, payloadBytes, versions, versionStep: step,
      moduleSizes: boxes.map((box, index) => Math.min(box.width, box.height) / (17 + versions[index] * 4)),
      seals: repackValidated(info, partLengths) });
    if (candidates.length >= maxCandidates) break;
  }
  return candidates;
}

// A reusable proof check for the experiment runner. Exact envelope identity
// preserves the signature/evidence bytes; the runner still verifies the
// recovered seals with the public key after independent image decoding.
export async function provePageSealAllocation(originalSeals, candidateSeals) {
  const original = await inspectPageEnvelope(originalSeals);
  const candidate = await inspectPageEnvelope(candidateSeals);
  if (candidate.version !== original.version || !bytesEqual(candidate.envelope, original.envelope)) {
    throw new Error("Experimental allocation changed the signed envelope");
  }
  return { exactEnvelope: true, envelopeBytes: original.envelope.length, transportVersion: original.version,
    payloadBytes: candidateSeals.map(seal => qrPayloadBytes(seal).length) };
}

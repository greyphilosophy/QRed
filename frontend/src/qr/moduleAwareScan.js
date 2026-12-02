// Second-stage QR recovery for pale symbols crossed by black or colored text.
// Use jsQR's finder/alignment geometry for module votes, then pass uncertain
// modules to the shared erasure decoder if ordinary QR correction fails.
import jsQR from "jsqr";
import { readErasedQrMatrix } from "./qrErasureRecovery.js";
import { bytePayloadFromCodewords, qredPayloadFromScanResult } from "./qrPayload.js";
import { isChromaticForeground, normalizeWatermarkLuminance } from "./watermarkFilter.js";

const OFFSETS = [0.15, 0.325, 0.5, 0.675, 0.85];
const MIN_SAMPLES = 4;

function moduleVote(matrix, mapping, original, normalized, width, height, paperColor, shouldContinue, onCandidate) {
  const votes = [];
  const unknown = new Uint8Array(matrix.width * matrix.height);
  for (let y = 0; y < matrix.height; y++) {
    if (shouldContinue && !shouldContinue()) return null;
    for (let x = 0; x < matrix.width; x++) {
      let light = 0, ink = 0;
      for (const dy of OFFSETS) for (const dx of OFFSETS) {
        const point = mapping(x + dx, y + dy);
        const sx = Math.floor(point.x), sy = Math.floor(point.y);
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const index = sy * width + sx;
        const value = normalized[index];
        // A QR watermark is neutral gray. Colored text is foreground even if
        // its *brightness* resembles our watermark, and black text hides it.
        // Midtones near the decision threshold are uncertain, not hard votes.
        if (value < 180 || isChromaticForeground(original, index * 4, paperColor)) continue;
        if (value <= 235) ink++;
        else if (value >= 245) light++;
      }
      const count = ink + light;
      const reliable = count >= MIN_SAMPLES && Math.abs(ink - light) >= Math.max(2, Math.ceil(count * 0.2));
      if (reliable) votes.push([x, y, ink > light]);
      else unknown[y * matrix.width + x] = 1;
      // Fully hidden modules retain the existing local-filter estimate.
    }
  }
  if (votes.length < matrix.width * matrix.height * 0.25) return null;
  for (const [x, y, dark] of votes) matrix.set(x, y, dark);
  if (onCandidate && unknown.some(Boolean)) {
    const bits = Uint8Array.from(unknown, (_, i) =>
      Number(matrix.get(i % matrix.width, Math.floor(i / matrix.width))));
    // Keep the transform paired with this copy of the sampled matrix. jsQR
    // may transpose its working matrix while trying a mirrored decode later.
    onCandidate({ bits, unknown, version: (matrix.width - 17) / 4, mapping });
  }
  return matrix;
}

function candidateLocation(mapping, size) {
  // These are the same coordinates/anchors used by jsQR's extractor. They
  // stay in the QR's orientation, even when it is rotated in the photograph.
  // scanQrImage maps this complete location back after any pixel resizing.
  return {
    topRightCorner: mapping(size, 0), topLeftCorner: mapping(0, 0),
    bottomRightCorner: mapping(size, size), bottomLeftCorner: mapping(0, size),
    topRightFinderPattern: mapping(size - 3.5, 3.5),
    topLeftFinderPattern: mapping(3.5, 3.5),
    bottomLeftFinderPattern: mapping(3.5, size - 3.5),
    bottomRightAlignmentPattern: mapping(size - 6.5, size - 6.5),
  };
}

// Only recover ordinary QRed byte payloads; generic QR decoding stays with jsQR.
export function recoverModuleAwareCandidate(candidate, shouldContinue = () => true) {
  if (!shouldContinue()) return null;
  const { bits, unknown, version, mapping } = candidate;
  if (!Number.isInteger(version) || version < 1 || version > 40) return null;
  const recovered = readErasedQrMatrix(bits, unknown, version, null,
    { allowRankedErasures: false, shouldContinue });
  if (!recovered || !shouldContinue()) return null;
  const bytes = bytePayloadFromCodewords(recovered.dataCodewords, version);
  if (!bytes) return null;
  const result = { data: "", binaryData: Array.from(bytes), version,
    moduleAware: true, erasureRecovered: true,
    ...(typeof mapping === "function" ? { location: candidateLocation(mapping, 17 + 4 * version) } : {}),
  };
  return qredPayloadFromScanResult(result) ? result : null;
}

export function scanModuleAwareQr(originalRgba, filteredRgba, width, height, normalizedImage = null,
  { paperColor = null, shouldContinue } = {}) {
  if (!width || !height || width * height > 2_500_000 ||
      originalRgba.length !== width * height * 4 ||
      filteredRgba.length !== width * height * 4) return null;

  const normalized = normalizedImage ?? normalizeWatermarkLuminance(originalRgba, width, height);
  // Extend jsQR with a synchronous per-module callback;
  // no second QR implementation, and no dependence on the original PDF.
  const candidates = [];
  const code = jsQR(filteredRgba, width, height, {
    inversionAttempts: "dontInvert",
    ...(shouldContinue ? { shouldContinue } : {}),
    moduleSampler: (matrix, mapping) => moduleVote(matrix, mapping, originalRgba, normalized, width, height,
      paperColor, shouldContinue, candidate => candidates.push(candidate)),
  });
  if (code) return { ...code, moduleAware: true };
  for (const candidate of candidates) {
    if (shouldContinue && !shouldContinue()) return null;
    const recovered = recoverModuleAwareCandidate(candidate, shouldContinue);
    if (recovered) return recovered;
  }
  return null;
}

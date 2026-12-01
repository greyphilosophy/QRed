// Second-stage QR recovery for pale symbols crossed by black or colored text.
// Use jsQR's existing finder/alignment geometry and Reed-Solomon decoder;
// only the per-module pixel decision differs from the ordinary decoder.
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
    onCandidate({ bits, unknown, version: (matrix.width - 17) / 4 });
  }
  return matrix;
}

 // Only recover ordinary QRed byte payloads; generic QR decoding stays with jsQR.
export function recoverModuleAwareCandidate(candidate, shouldContinue = () => true) {
  if (!shouldContinue()) return null;
  const { bits, unknown, version } = candidate;
  if (!Number.isInteger(version) || version < 1 || version > 40) return null;
  const recovered = readErasedQrMatrix(bits, unknown, version, null,
    { allowRankedErasures: false });
  if (!recovered || !shouldContinue()) return null;
  const bytes = bytePayloadFromCodewords(recovered.dataCodewords, version);
  if (!bytes) return null;
  const result = { data: "", binaryData: Array.from(bytes), version,
    moduleAware: true, erasureRecovered: true };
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

import { recoverAdaptiveGrid } from "./adaptiveGrid.js";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createQRedQrSymbol } from "../qredQr.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { qrPayloadBytes, sealString } from "../sealFormat.js";
import { decodePhotoWithRecovery } from "./decodePhotoRecovery.js";
import { pageWatermarkRegions } from "./watermarkLayout.js";

const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";

// Generated pixels only. The dark logo covers the upper-left finder, while
// a heading and lines of type overlap data under uneven illumination.
function faintPrint({ modules }) {
  const width = 2000, height = 2600, data = new Uint8ClampedArray(width * height * 4);
  const [region] = pageWatermarkRegions(1);
  let state = 47;
  for (let y = 0; y < height; y++) {
    const v = (y - 135) / 2330;
    for (let x = 0; x < width; x++) {
      const u = (x - 100 + 16 * v) / (1800 + 32 * v);
      let gray = 65;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) {
        const gx = -.7 + (u - region.x) / region.width * modules.size;
        const gy = .8 + (v - region.y) / region.height * modules.size;
        const col = Math.floor(gx), row = Math.floor(gy);
        const inside = col >= 0 && col < modules.size && row >= 0 && row < modules.size;
        const dark = inside && modules.get(row, col);
        const paper = 201 - 90 * ((u - .5) ** 2 + (v - .5) ** 2);
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        const grain = (state / 2 ** 32 - .5) * 2;
        gray = paper - (dark ? 8 : 0) + grain * (dark ? 12 : 5);
        const logo = gx < 11 && gy < 9 && (gx < 5 || gy < 3);
        const banner = gy > 65 && gy < 71;
        const type = gy > 16 && gy < 166 && gy % 4 < 1.7 && gx % 9 < 7 && gx % 1.3 < .45;
        if (inside && (logo || banner || type)) gray = 47;
      }
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = gray;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

it("reads a faint dense print with one obscured finder through the still-photo dispatcher", async () => {
  const content = Array.from({ length: 49 }, (_, i) => `Fictional parcel ${100 + i}: routed to warehouse C.`).join("\n");
  const { seals } = await createQRedSeals({ content, publicKey, privateKey, encodingStrategy: "plaintext",
    timestamp: "2026-11-13T12:00:00Z" });
  const qr = createQRedQrSymbol(seals[0], { errorCorrectionLevel: "M" });
  expect(qr.version).toBe(40);
  const image = faintPrint(qr), stages = [];
  const digest = () => createHash("sha256").update(image.data).digest("hex");
  const before = digest();
  const result = await decodePhotoWithRecovery(image, { publicKey, returnPayload: true,
    onStage: ({ stage }) => stages.push(stage) });
  // The offset and variable ink grain leave some parity blocks undecodable
  // until the early two-finder reader recalibrates on recovered blocks.
  expect(stages.at(-1), stages.join(", ")).toBe("rectified-fast");
  expect(result.status).toBe("found");
  expect(result.text).toBe(seals[0]);
  expect(digest()).toBe(before);
  await expect(verifyQRedSeals([result.text], publicKey)).resolves.toMatchObject({
    status: "VALID", signature_valid: true, content,
  });
  const changed = qrPayloadBytes(result.text);
  changed[changed.length - 1] ^= 1;
  await expect(verifyQRedSeals([sealString(changed)], publicKey)).resolves.toMatchObject({ status: "INVALID" });
}, 70_000);

// A corner extrapolated from two finders can drift more than half a module
// at the edge. Unwrap displacements from the supported interior to recover
// the original cell indices instead of reading the neighboring row.
it("tracks a gradually displaced edge and stops on cancellation", async () => {
  const { seals } = await createQRedSeals({ content: "Fictional parcel 19. ".repeat(54),
    publicKey, privateKey, encodingStrategy: "plaintext", timestamp: "2026-11-13T12:00:00Z" });
  const { version, modules } = createQRedQrSymbol(seals[0], { errorCorrectionLevel: "M" });
  const pitch = 8, side = pitch * (modules.size + 4);
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const col = Math.floor(x / pitch) - 2, row = Math.floor(y / pitch) - 2;
    const ink = col >= 0 && row >= 0 && row < modules.size && col < modules.size && modules.get(row, col);
    const i = (y * side + x) * 4;
    data.fill(ink ? 180 : 188, i, i + 3);
  }
  const image = { width: side, height: side, data };
  const measured = (x, y) => ({ x: (x + 2) * pitch - .5,
    y: (y + 2 + .85 * Math.max(0, 1 - 2 * y / modules.size)) * pitch - .5 });
  let polls = 0;
  expect(recoverAdaptiveGrid(image, measured, version, () => ++polls < pitch * modules.size + 10)).toBeNull();
  expect(recoverAdaptiveGrid(image, measured, version, () => true)?.seal).toBe(seals[0]);
}, 15_000);

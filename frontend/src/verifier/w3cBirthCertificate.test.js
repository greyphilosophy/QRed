import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { readFixture, readFixtureJson } from "../testSupport/fixtureFiles.js";
import { scanQrImage } from "../qr/scanQrImage.js";
import { qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { comparePageReading } from "./photoReading.js";
import { changedCharacters, createReviewItems } from "./reviewFindings.js";
import { offlineReader } from "./testSupport/offlineReader.js";
import { digest } from "./testSupport/sealingOcrTrace.js";

const family = "w3c-birth-certificate";
const scale = 8;
afterEach(() => vi.unstubAllGlobals());

// Figure 1 is only 500 × 386. Enlarge the same fixed field in both cases.
// Copy the preceding 2 over the 3 on the second canvas, without using host fonts.
function dateCrop(image, edited) {
  const page = createCanvas(image.width, image.height).getContext("2d");
  page.drawImage(image, 0, 0);
  if (edited) page.putImageData(page.getImageData(183, 157, 4, 6), 187, 157);
  const crop = createCanvas(45 * scale, 12 * scale);
  const context = crop.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(page.canvas, 171, 154, 45, 12, 0, 0, crop.width, crop.height);
  return crop;
}

it("reads the W3C date independently and flags a one-digit year change for review", async () => {
  const bytes = readFixture(family, "bc-front.png");
  expect(digest(bytes)).toBe("3eba36961dc1d8a43c2eb2fca2dff22044e0c37bae43a41ee219d8f42ca464dc");
  const image = await loadImage(bytes);
  const original = dateCrop(image, false), edited = dateCrop(image, true);
  const reader = offlineReader();
  try {
    const before = await reader.read(original);
    const after = await reader.read(edited);
    // Example 1 supplies the reference after OCR. No credential proof is verified here.
    const { credentialSubject } = readFixtureJson(family, "example-1-unsigned.jsonld");
    const date = credentialSubject.newborn.birthDate.slice(0, 10);
    expect(date).toBe("2023-10-05");
    expect(before.words.map(word => word.text)).toEqual([date]);
    expect(after.words.map(word => word.text)).toEqual(["2022-10-05"]);
    const clean = comparePageReading(date, before, original);
    const changed = comparePageReading(date, after, edited);
    expect(clean.status).toBe("matches");
    expect(createReviewItems(clean)).toEqual([]);
    expect(changed.status).toBe("differences");
    const items = createReviewItems(changed);
    expect(items).toHaveLength(1);
    const { expected, observed, boxes } = items[0].difference;
    expect(boxes).toEqual([after.words[0].bbox]);
    const { x0, y0, x1, y1 } = boxes[0];
    const x = (187 + 2 - 171) * scale, y = (157 + 3 - 154) * scale;
    expect(x0 <= x && x <= x1 && y0 <= y && y <= y1).toBe(true);
    // Any of the three 2s could satisfy a value-only check. Only the fourth digit changed.
    const highlighted = digit => [
      { text: "202", changed: false }, { text: digit, changed: true }, { text: "-10-05", changed: false },
    ];
    expect(changedCharacters(expected, observed)).toEqual({
      expected: highlighted("3"), observed: highlighted("2"),
    });
  } finally { reader.dispose(); }
}, 20000);

it("reads the standalone Example 1 barcode without mistaking it for a QRed seal", async () => {
  const image = await loadImage(readFixture(family, "example-1-qr.gif"));
  const { width, height } = image;
  const context = createCanvas(width, height).getContext("2d");
  context.drawImage(image, 0, 0);
  const code = scanQrImage(context.getImageData(0, 0, width, height).data, width, height);
  expect(code?.data).toMatch(/^VC1-/);
  expect(digest(code.data)).toBe("f8b57d0da2369fa31ae5ce2d25601ee9c5f120dc0c638b8f0bf6851082dfa31a");
  expect(qredPayloadFromScanResult(code)).toBeNull();
});

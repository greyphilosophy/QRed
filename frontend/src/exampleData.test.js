import { expect, it } from "vitest";
import jsQR from "jsqr";
import { EXAMPLE_DOCUMENT, EXAMPLE_PUBLIC_KEY, EXAMPLE_SEALS, getExampleWords } from "./exampleData.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { comparePhotoText } from "./verifier/photoTextComparison.js";
import { createReviewItems } from "./verifier/reviewFindings.js";
import originalSvg from "./assets/example/harbor-original.svg?raw";
import changedSvg from "./assets/example/harbor-changed.svg?raw";

// Rasterize the actual bundled QR's horizontal SVG strokes so the fixture test
// checks its encoded payload, not a newly generated symbol made from the data.
function readIllustratedSeal(svg) {
  const [, extent] = svg.match(/<svg id="sample-seal"[^>]*viewBox="0 0 (\d+) \d+"/);
  const [, path] = svg.match(/<path id="seal-modules" d="([^"]+)"/);
  const scale = 4, width = Number(extent) * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, left, center, length] of path.matchAll(/M(\d+) (\d+\.5)h(\d+)/g)) {
    const x = Number(left) * scale, y = (Number(center) - .5) * scale;
    for (let row = y; row < y + scale; row++) {
      for (let col = x; col < x + Number(length) * scale; col++) {
        pixels.set([21, 50, 78, 255], (row * width + col) * 4);
      }
    }
  }
  return jsQR(pixels, width, width)?.data;
}

it("authenticates the illustrated sample and flags only its changed day while keeping the same seal", async () => {
  expect(readIllustratedSeal(originalSvg)).toBe(EXAMPLE_SEALS[0]);
  expect(changedSvg).toBe(originalSvg.replace(/(id="booking-day"[^>]*>)12(<)/,
    (_match, before, after) => `${before}17${after}`));
  expect(EXAMPLE_DOCUMENT.original.seals).toBe(EXAMPLE_SEALS);
  expect(EXAMPLE_DOCUMENT.changed.seals).toBe(EXAMPLE_SEALS);
  expect(EXAMPLE_DOCUMENT.original.url.startsWith("data:image/svg+xml;")).toBe(true);
  expect(EXAMPLE_DOCUMENT.changed.url.startsWith("data:image/svg+xml;")).toBe(true);

  const verified = await verifyQRedSeals(EXAMPLE_SEALS, EXAMPLE_PUBLIC_KEY);
  expect(verified).toMatchObject({ status: "VALID", signature_valid: true,
    content: EXAMPLE_DOCUMENT.signedText, pdf: true, page_number: 1, page_count: 1 });
  const original = comparePhotoText(verified.content, getExampleWords(), EXAMPLE_DOCUMENT);
  expect(original).toMatchObject({ status: "matches", differences: [], uncertainCount: 0 });

  const changed = comparePhotoText(verified.content, getExampleWords(true), EXAMPLE_DOCUMENT);
  expect(changed.status).toBe("differences");
  expect(changed.differences).toHaveLength(1);
  expect(changed.differences[0]).toMatchObject({ expected: "12", observed: "17" });
  const items = createReviewItems(changed);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ reason: "Number or date", difference: {
    boxes: [getExampleWords(true).find(word => word.lineId === "date" && word.text === "17").bbox],
  } });
});

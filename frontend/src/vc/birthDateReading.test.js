import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { readFixture } from "../testSupport/fixtureFiles.js";
import { offlineReader } from "../verifier/testSupport/offlineReader.js";
import { dateBox, drawDateCrop, readBirthDate } from "./birthDateReading.js";

afterEach(() => vi.unstubAllGlobals());

// A confident reading at one scale can misread the day. Keep both readings for
// review even if one agrees with the barcode or the other has higher confidence.
it("keeps every W3C date reading and preserves a real change to the year at both sizes", async () => {
  const image = await loadImage(readFixture("w3c-birth-certificate", "bc-front.png"));
  const page = createCanvas(image.width, image.height), context = page.getContext("2d");
  context.drawImage(image, 0, 0);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const reader = offlineReader();
  const read = vi.spyOn(reader, "read");
  const box = dateBox({ x: 216, y: 166 }, { x: 171, y: 154 });
  const { signal } = new AbortController();
  try {
    const before = await readBirthDate(reader, page, box, signal);
    context.putImageData(context.getImageData(183, 157, 4, 6), 187, 157);
    const after = await readBirthDate(reader, page, box, signal);
    expect(before).toContain("2023-10-05");
    expect(after).toContain("2022-10-05");
    expect(read.mock.calls.map(args => args.length)).toEqual([1, 1, 1, 1]);
    const passes = await Promise.all(read.mock.results.map(result => result.value));
    for (const [index, { words }] of passes.entries()) {
      const text = words.map(word => word.text).join(" ");
      expect(text).toMatch(index < 2 ? /^2023-10-\d\d$/ : /^2022-10-\d\d$/);
      expect(index < 2 ? before : after).toContain(text);
    }
  } finally { reader.dispose(); }
}, 20000);

it("rejects tiny boxes and bounds both dimensions on large selections", () => {
  expect(dateBox({ x: 0, y: 0 }, { x: 200, y: 3 })).toBeNull();
  expect(dateBox({ x: 0, y: 0 }, { x: 10, y: 40 })).toBeNull();
  const page = createCanvas(3000, 2000), crop = createCanvas(1, 1);
  drawDateCrop(crop, page, dateBox({ x: 0, y: 0 }, { x: 3000, y: 2000 }));
  expect([crop.width, crop.height]).toEqual([210, 140]);
});

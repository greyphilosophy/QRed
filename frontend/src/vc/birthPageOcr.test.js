import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { readFixture } from "../testSupport/fixtureFiles.js";
import * as photos from "../verifier/photoOcr.js";
import { offlineReader } from "../verifier/testSupport/offlineReader.js";
import { readBirthPage } from "./birthPageOcr.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The tiny Figure 1 illustration contains a second, untouched issue date.
// Reading either date by value alone could hide the changed birth year. The
// day is unreliable here, so verify the year at the actual edited pixels.
it("finds the printed year on both full W3C pages without a date selection or signed reference", async () => {
  const image = await loadImage(readFixture("w3c-birth-certificate", "bc-front.png"));
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const open = vi.spyOn(photos, "openPagePhoto");
  const readers = [offlineReader(), offlineReader()];
  vi.spyOn(photos, "createPhotoOcrReader").mockReturnValueOnce(readers[0]).mockReturnValueOnce(readers[1]);
  for (const altered of [false, true]) {
    const page = createCanvas(image.width, image.height), ctx = page.getContext("2d");
    ctx.drawImage(image, 0, 0);
    if (altered) ctx.putImageData(ctx.getImageData(183, 157, 4, 6), 187, 157);
    open.mockResolvedValueOnce(page);
    const { width, height, words } = await readBirthPage(new Blob());
    expect([width, height]).toEqual([image.width, image.height]);
    const date = words.find(({ bbox: b }) => b.x0 <= 189 && b.x1 >= 189 && b.y0 <= 160 && b.y1 >= 160);
    expect(date?.text).toMatch(altered ? /^2022-10-/ : /^2023-10-/);
    expect(words.some(word => word.text === "Hospital")).toBe(true);
  }
}, 30000);

it("releases a late photo after cancellation without starting recognition", async () => {
  const controller = new AbortController(), loading = Promise.withResolvers();
  vi.spyOn(photos, "openPagePhoto").mockReturnValue(loading.promise);
  const reader = { dispose: vi.fn(), prepare: vi.fn() };
  vi.spyOn(photos, "createPhotoOcrReader").mockReturnValue(reader);
  const pending = readBirthPage(new Blob(), { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const page = { width: 1224, height: 1584 };
  loading.resolve(page);
  await loading.promise;
  expect(page).toEqual({ width: 0, height: 0 });
  expect(reader.prepare).not.toHaveBeenCalled();
  expect(reader.dispose).toHaveBeenCalledOnce();
});

it.each(["abort", "timeout"])("ends a stalled read on %s and discards late worker events", async action => {
  vi.useFakeTimers();
  const controller = new AbortController(), started = Promise.withResolvers(), onProgress = vi.fn();
  const page = { width: 1224, height: 1584 };
  const worker = { recognize: vi.fn(() => { started.resolve(); return new Promise(() => {}); }) };
  const reader = { dispose: vi.fn(), prepare: vi.fn().mockResolvedValue(worker) };
  vi.spyOn(photos, "openPagePhoto").mockResolvedValue(page);
  vi.spyOn(photos, "createPhotoOcrReader").mockReturnValue(reader);
  const pending = readBirthPage(new Blob(), { signal: controller.signal, onProgress });
  await started.promise;
  expect(worker.recognize).toHaveBeenCalledWith(page, {}, { text: true, blocks: true });
  const progress = reader.prepare.mock.calls[0][0];
  progress({ status: "recognizing text", progress: .5, text: "private" });
  expect(onProgress).toHaveBeenCalledWith({ status: "recognizing text", progress: .5 });
  if (action === "abort") controller.abort();
  else vi.advanceTimersByTime(45_000);
  await expect(pending).rejects.toThrow(action === "abort" ? /abort/i : /too long/);
  progress({ status: "recognizing text", progress: .9 });
  expect(onProgress).toHaveBeenCalledOnce();
  expect(page).toEqual({ width: 0, height: 0 });
  expect(reader.dispose).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

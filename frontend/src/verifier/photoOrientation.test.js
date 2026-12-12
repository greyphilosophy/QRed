import { createCanvas } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { drawPhotoRegion, orientPhoto } from "./photoOrientation.js";
import { offlineReader } from "./testSupport/offlineReader.js";

afterEach(() => vi.unstubAllGlobals());

// The crop coordinates are upright, while the original high-resolution file
// is still in camera coordinates. Sampling the wrong region can hide an edit.
it.each([0, 1, 2, 3])("reads the same asymmetric crop after %i turns", async turns => {
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const original = createCanvas(32, 24);
  const ctx = original.getContext("2d");
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
    ctx.fillStyle = `rgb(${x * 7}, ${y * 9}, 90)`;
    ctx.fillRect(x, y, 1, 1);
  }
  const copy = createCanvas(32, 24);
  copy.getContext("2d").drawImage(original, 0, 0);
  const { canvas } = await orientPhoto(copy, {}, undefined, turns);
  const detail = createCanvas(9, 6).getContext("2d");
  original.naturalWidth = original.width;
  original.naturalHeight = original.height;
  drawPhotoRegion(detail, turns ? { turns, original } : original, 3, 7, 9, 6, 0, 0, 9, 6);
  expect(detail.getImageData(0, 0, 9, 6).data).toEqual(canvas.getContext("2d").getImageData(3, 7, 9, 6).data);
});

// An original paired with a separate seal sheet carries no QR hint.
it("uses independent English text to orient a sideways original", async () => {
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const reader = offlineReader();
  const paper = createCanvas(800, 600);
  const ctx = paper.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 800, 600);
  ctx.fillStyle = "black";
  ctx.font = "36px sans-serif";
  ctx.fillText("Dispatch records", 60, 100);
  ctx.fillText("Status approved", 60, 180);
  ctx.fillText("Scheduled delivery", 60, 260);
  try {
    const sideways = await orientPhoto(paper, reader, undefined, 1);
    expect(await reader.detectTurns(sideways.canvas)).toBe(3);
  } finally { reader.dispose(); }
}, 20000);

import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, degrees, rgb } from "pdf-lib";
import { expect, it } from "vitest";
import { openEditorPreview } from "./editorPreview.js";

async function fixture() {
  const pdf = await PDFDocument.create();
  const pass = pdf.addPage([612, 792]);
  function box(x, y, width = 180, height = 180) {
    pass.drawRectangle({ x, y, width, height, borderWidth: 1, borderColor: rgb(0.15, 0.35, 0.55) });
  }
  box(394, 547);
  pass.drawText("QR seal", { x: 455, y: 526, size: 12 });
  box(40, 547);
  pass.drawRectangle({ x: 130, y: 621, width: 1, height: 1, color: rgb(0.98, 1, 1) });
  box(40, 291, 154);
  box(394, 291);
  pass.drawText("Not available", { x: 419, y: 362 });
  box(40, 55);
  pass.drawRectangle({ x: 39, y: 99, width: 3, height: 4, color: rgb(1, 1, 1) });
  box(394, 55, 20, 20);
  const rotated = pdf.addPage([400, 300]);
  rotated.setCropBox(40, 50, 320, 210);
  rotated.setRotation(degrees(90));
  rotated.drawRectangle({ x: 60, y: 90, width: 140, height: 140, borderWidth: 2, borderColor: rgb(0, 0, 0) });
  pdf.addPage([3000, 900]);
  return new File([await pdf.save()], "pickup-pass.pdf", { type: "application/pdf" });
}

it("suggests only complete empty squares, inset inside the visible outline in displayed points", async () => {
  const preview = await openEditorPreview(await fixture());
  const canvas = createCanvas(1, 1);
  try {
    expect(preview.pageCount).toBe(3);
    // The other squares contain text or a tiny almost-white mark, have a
    // broken side, or are checkbox-sized. None can safely reserve a QR.
    expect(await preview.render(1, canvas)).toEqual({
      width: 612, height: 792, suggestions: [{ x: 398, y: 69, size: 173 }],
    });
    expect([canvas.width, canvas.height]).toEqual([1224, 1584]);
    expect(await preview.render(2, canvas)).toEqual({
      width: 210, height: 320, suggestions: [{ x: 44, y: 24, size: 132 }],
    });
  } finally { await preview.close(); }
});

it("bounds the largest edge and skips suggestion work on thumbnails", async () => {
  const preview = await openEditorPreview(await fixture());
  const main = createCanvas(1, 1), thumbnail = createCanvas(1, 1);
  try {
    const [full, reduced] = await Promise.all([
      preview.render(3, main),
      preview.render(1, thumbnail, { thumbnail: true }),
    ]);
    expect(full).toEqual({ width: 3000, height: 900, suggestions: [] });
    expect([main.width, main.height]).toEqual([1800, 540]);
    expect(reduced).toEqual({ width: 612, height: 792, suggestions: [] });
    expect(thumbnail.height).toBe(160);
    expect(thumbnail.getContext("2d").getImageData(0, 0, thumbnail.width, thumbnail.height)
      .data.some(value => value < 200)).toBe(true);
  } finally { await preview.close(); }
});

it("does not publish a stale page after a switch or keep the preview usable after cancellation", async () => {
  const document = new AbortController(), request = new AbortController();
  const preview = await openEditorPreview(await fixture(), { signal: document.signal });
  const canvas = createCanvas(1, 1);
  const first = preview.render(1, canvas, { signal: request.signal });
  request.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(canvas.width).toBe(1);
  await preview.render(2, canvas);
  expect(canvas.width).toBe(420);
  const next = preview.render(3, canvas);
  document.abort();
  await expect(next).rejects.toMatchObject({ name: "AbortError" });
  await preview.close();
  await expect(preview.render(1, canvas)).rejects.toMatchObject({ name: "AbortError" });
  expect(canvas.width).toBe(420);
});

it("stops opening when the selected file changes during the initial read", async () => {
  const file = await fixture();
  const controller = new AbortController();
  await expect(openEditorPreview({
    async arrayBuffer() {
      controller.abort();
      return file.arrayBuffer();
    },
  }, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
});

it("limits proposals on a form containing many matching boxes", async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([612, 792]);
  for (let row = 0; row < 5; row++) {
    for (let column = 0; column < 4; column++) {
      page.drawRectangle({ x: 20 + column * 145, y: 20 + row * 145, width: 120, height: 120,
        borderWidth: 2, borderColor: rgb(0, 0, 0) });
    }
  }
  const preview = await openEditorPreview(new Blob([await source.save()]));
  try {
    const { suggestions } = await preview.render(1, createCanvas(1, 1));
    expect(suggestions).toHaveLength(8);
    expect(suggestions[0]).toEqual({ x: 24, y: 76, size: 112 });
  } finally { await preview.close(); }
});

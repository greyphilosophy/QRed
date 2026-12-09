import { expect, it, vi } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { needsPageReread, pageReadingCanvas, preferPageReread } from "./photoOcrFallback.js";

const words = (text, confidence) => text.split(" ").map(text => ({ text, confidence }));
it("retries a noisy reading but leaves a clear page on its fast path", () => {
  expect(needsPageReread(words("Invoice total payable by next Friday", 50))).toBe(true);
  expect(needsPageReread(words("Invoice total payable by next Friday", 96))).toBe(false);
  expect(needsPageReread(words("Friday", 40))).toBe(false);
});
it("selects a better independent reading, including a genuinely changed amount", () => {
  const before = words("Invoice t0ta1 payable by next Fr1day 100.00", 50);
  expect(preferPageReread(before, words("Invoice total payable by next Friday 900.00", 96))).toBe(true);
  expect(preferPageReread(before, words("Friday", 99))).toBe(false);
  expect(preferPageReread(words("Invoice total payable by next Friday", 96), before)).toBe(false);
  expect(preferPageReread(before, words("Invoice total payable by next Friday", NaN))).toBe(false);
});
it("refuses absent, clipped, reversed or implausibly small paper boundaries", () => {
  const size = { width: 1000, height: 1400 };
  const corners = [{x:10,y:10},{x:990,y:10},{x:990,y:1390},{x:10,y:1390}];
  for (const invalid of [null, corners.slice(1), [...corners].reverse(),
    corners.map(p => ({x:p.x/10,y:p.y/10})), corners.map(p => ({...p,x:p.x+100}))])
    expect(pageReadingCanvas(size, invalid)).toBeNull();
});

it("bounds the first and second readings independently", () => {
  const noisy = Array(4001).fill({ text: "A", confidence: 40 });
  const clear = Array(4001).fill({ text: "A", confidence: 96 });
  expect(needsPageReread(noisy.slice(0, 4))).toBe(false);
  expect(needsPageReread(noisy.slice(0, 5))).toBe(true);
  expect(needsPageReread(noisy.slice(0, 4000))).toBe(true);
  expect(needsPageReread(noisy)).toBe(false);
  expect(preferPageReread(noisy.slice(0, 4000), clear.slice(0, 4000))).toBe(true);
  expect(preferPageReread(noisy.slice(0, 4000), clear)).toBe(false);
});

it("measures reliability by non-space characters and retries only below 80 percent", () => {
  const short = words("A B C D", 85);
  expect(needsPageReread([...short, ...words("E", 84)])).toBe(false);
  expect(needsPageReread([...short, { text: " E ", confidence: 84 }])).toBe(false);
  expect(needsPageReread([...short, ...words("EF", 84)])).toBe(true);
});

it("requires a five-point gain, 60 percent coverage and no loss of reliable characters", () => {
  const before = words("1234567890", 50);
  expect(preferPageReread(before, words("123456", 55))).toBe(true);
  expect(preferPageReread(before, words("123456", 54))).toBe(false);
  expect(preferPageReread(before, words("12345", 99))).toBe(false);
  const mixed = [...words("VOID", 90), ...words("123456", 10)];
  expect(preferPageReread(mixed, [...words("VOID", 96), ...words("12", 75)])).toBe(true);
  expect(preferPageReread(mixed, [...words("VOI", 96), ...words("123", 75)])).toBe(false);
});

// Omit the desk only when the measured page covers at least half the image.
// Keep every page pixel at its native coordinates, including faint additions
// at the edges, without using signed layout boxes to mask the image.
it("clips the desk at the half-area boundary without moving or rescaling paper ink", () => {
  const source = createCanvas(100, 80);
  const context = source.getContext("2d");
  context.fillStyle = "black";
  context.fillRect(0, 0, 100, 80);
  context.fillStyle = "rgb(200, 200, 200)";
  context.fillRect(25, 0, 50, 80);
  context.fillStyle = "red";
  context.fillRect(74, 79, 1, 1);
  const corners = right => [{ x: 25, y: 0 }, { x: right, y: 0 }, { x: right, y: 80 }, { x: 25, y: 80 }];
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  try {
    expect(pageReadingCanvas(source, corners(74))).toBeNull();
    const page = pageReadingCanvas(source, corners(75));
    expect(page).not.toBeNull();
    expect([page.width, page.height]).toEqual([100, 80]);
    const pixels = (canvas, x, width) => canvas.getContext("2d").getImageData(x, 0, width, 80).data;
    const original = pixels(source, 25, 50);
    expect(pixels(page, 25, 50).every((value, index) => value === original[index])).toBe(true);
    for (const x of [0, 75]) expect(pixels(page, x, 25).every(channel => channel === 255)).toBe(true);
    expect([...pixels(source, 0, 1).slice(0, 4)]).toEqual([0, 0, 0, 255]);
  } finally { vi.unstubAllGlobals(); }
});

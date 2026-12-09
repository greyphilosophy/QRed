import jsQR from "jsqr";
import { beforeEach, expect, it, vi } from "vitest";
import { encodeChunk, sealString } from "../sealFormat.js";
import { createQrFrameScanner } from "./scanQrImage.js";
import { scanPageAlignedImage } from "./pageAlignedScan.js";

vi.mock("jsqr", () => ({ default: vi.fn(() => null) }));
vi.mock("./pageAlignedScan.js", () => ({ scanPageAlignedImage: vi.fn(() => []) }));
beforeEach(() => {
  vi.mocked(jsQR).mockReset().mockReturnValue(null);
  vi.mocked(scanPageAlignedImage).mockReset().mockReturnValue([]);
});

const pixels = new Uint8ClampedArray(200 * 200 * 4).fill(255);
const frame = scan => scan(pixels, 200, 200);
const widths = () => jsQR.mock.calls.map(([, width]) => width);
function chunk(index = 0) {
  // A recognizable transport is only a scheduling hint; signature validation
  // stays with the verifier. Real signed PDF fixtures cover that integration.
  const bytes = encodeChunk(new Uint8Array(32).fill(23), index, 4,
    Uint8Array.from([0, 255, 128, index]));
  return { data: "", binaryData: Array.from(bytes) };
}

it("starts whole-page scanning with the watermark preview and still learns a footer strategy", () => {
  const watermark = createQrFrameScanner({ preferWatermark: true });
  jsQR.mockReturnValueOnce(chunk());
  expect(frame(watermark)).toMatchObject({ watermark: true });
  expect(jsQR).toHaveBeenCalledTimes(1);
  const footer = createQrFrameScanner({ preferWatermark: true });
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(chunk()).mockReturnValueOnce(chunk(1));
  expect(frame(footer)).toBeNull();
  expect(frame(footer).watermark).toBeUndefined();
  expect(frame(footer).watermark).toBeUndefined();
  expect(jsQR).toHaveBeenCalledTimes(4);
});

it("keeps page-aligned and module-aware fallbacks reachable after watermark-first misses", () => {
  const scan = createQrFrameScanner({ preferWatermark: true });
  for (let i = 0; i < 10; i++) frame(scan);
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
  expect(jsQR.mock.calls.some(([, , , options]) => options.moduleSampler)).toBe(true);
});

// Dense pages may miss at 1 MP. Keep the 2.5 MP pass immediately afterward
// and preserve the original coordinate frame for overlays.
it("tries a small document preview before its full watermark fallback, returning original coordinates", () => {
  const width = 1440, height = 1920, original = new Uint8ClampedArray(width * height * 4).fill(255);
  const scan = createQrFrameScanner({ preferWatermark: true });
  expect(scan(original, width, height)).toBeNull();
  expect(jsQR.mock.calls[0][1] * jsQR.mock.calls[0][2]).toBeLessThanOrEqual(1_000_000);
  const code = { ...chunk(), location: { topLeftCorner: { x: 20, y: 30 } } };
  jsQR.mockReturnValueOnce(code);
  const found = scan(original, width, height), [, w, h] = jsQR.mock.lastCall;
  expect(w * h).toBeGreaterThan(1_000_000);
  expect(w * h).toBeLessThanOrEqual(2_500_000);
  expect(found.location.topLeftCorner).toEqual({ x: 20.5 * width / w - .5, y: 30.5 * height / h - .5 });
  expect(original[0]).toBe(255);
});

it("limits a live frame to one decode and spreads retries across subsequent frames", () => {
  const scan = createQrFrameScanner();
  const pixels = new Uint8ClampedArray(200 * 200 * 4).fill(255);
  for (let frame = 0; frame < 5; frame += 1) {
    scan(pixels, 200, 200);
    expect(jsQR).toHaveBeenCalledTimes(frame + 1);
  }
  expect(vi.mocked(jsQR).mock.calls.map(([, width, height]) => [width, height])).toEqual([
    [200, 200], [180, 180], [250, 250], [300, 300], [200, 200],
  ]);
});

it("uses one color-aware module pass across live frames instead of reserving it for uploads", () => {
  const scan = createQrFrameScanner();
  const pixels = new Uint8ClampedArray(200 * 200 * 4).fill(255);
  for (let frame = 0; frame < 6; frame++) scan(pixels, 200, 200);
  expect(jsQR).toHaveBeenCalledTimes(6);
  expect(typeof vi.mocked(jsQR).mock.calls.at(-1)[3]?.moduleSampler).toBe("function");
});

// Remember a successful strategy, never the pixels, geometry or decoded
// result of a previous frame. Transport recognition is only a scheduling
// hint. The verifier separately checks authenticity.
it("uses fresh pixels and finder coordinates at a promoted retry scale", () => {
  const scan = createQrFrameScanner();
  const code = (index, x, y) => ({ ...chunk(index), location: { topLeftFinderPattern: { x, y } } });
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(code(0, 4, 7)).mockReturnValueOnce(code(1, 13, 21));
  const read = gray => scan(new Uint8ClampedArray(201 * 137 * 4).fill(gray), 201, 137);
  expect(read(32)).toBeNull();
  const first = read(64), second = read(96);
  expect(widths()).toEqual([201, 180, 180]);
  expect(jsQR.mock.calls.map(([data]) => data[0])).toEqual([32, 64, 96]);
  expect(first.binaryData).toEqual(chunk(0).binaryData);
  expect(second.binaryData).toEqual(chunk(1).binaryData);
  // Camera overlays use original pixel centers. Rounding the resized
  // dimensions makes the two scale factors slightly different.
  expect(first.location.topLeftFinderPattern).toEqual({ x: 4.5 * 201 / 180 - .5, y: 7.5 * 137 / 123 - .5 });
  expect(second.location.topLeftFinderPattern).toEqual({ x: 13.5 * 201 / 180 - .5, y: 21.5 * 137 / 123 - .5 });
});

it.each(["binary", "URL"])("reuses a successful scale for the next %s seal", format => {
  const scan = createQrFrameScanner();
  const first = chunk(0), second = chunk(1);
  if (format === "URL") {
    first.data = sealString(Uint8Array.from(first.binaryData));
    delete first.binaryData;
  }
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(first).mockReturnValueOnce(second);
  expect(frame(scan)).toBeNull();
  expect(frame(scan)).toEqual(first);
  expect(frame(scan)).toEqual(second);
  expect(widths()).toEqual([200, 180, 180]);
});

it("falls back immediately after the preferred strategy misses on a fresh frame", () => {
  const scan = createQrFrameScanner();
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(chunk());
  frame(scan); frame(scan);
  const fresh = new Uint8ClampedArray(pixels.length).fill(80);
  expect(scan(fresh, 200, 200)).toBeNull();
  expect(jsQR.mock.lastCall[0][0]).toBe(80);
  const nextPage = chunk(1);
  jsQR.mockReturnValueOnce(nextPage);
  expect(scan(fresh, 200, 200)).toEqual(nextPage);
  expect(widths()).toEqual([200, 180, 180, 200]);
  jsQR.mockReturnValueOnce(chunk(2));
  scan(fresh, 200, 200);
  expect(widths().at(-1)).toBe(200);
});

it("preserves module-aware recovery when that strategy is preferred", () => {
  const scan = createQrFrameScanner();
  jsQR.mockImplementation((data, width, height, options) => options.moduleSampler ? chunk() : null);
  for (let i = 0; i < 5; i++) expect(frame(scan)).toBeNull();
  expect(frame(scan)).toMatchObject({ moduleAware: true, watermark: true });
  expect(frame(scan)).toMatchObject({ moduleAware: true, watermark: true });
  expect(jsQR).toHaveBeenCalledTimes(7);
  expect(typeof jsQR.mock.lastCall[3].moduleSampler).toBe("function");
});

it("lets other strategies run after the preferred strategy repeats the same seal", () => {
  const scan = createQrFrameScanner();
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(chunk()).mockReturnValueOnce(chunk());
  frame(scan); frame(scan); frame(scan);
  // All remaining strategies, including shallow page alignment, must get a
  // turn even if the preferred strategy continues to see the same chunk.
  jsQR.mockImplementation((data, width) => width === 180 ? chunk() : null);
  for (let i = 0; i < 9; i++) frame(scan);
  expect(widths().slice(0, 4)).toEqual([200, 180, 180, 200]);
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
  expect(jsQR.mock.calls.some(([, , , options]) => options.moduleSampler)).toBe(true);
});

it("reaches full-page recovery when different strategies keep returning different old chunks", () => {
  const scan = createQrFrameScanner();
  jsQR.mockImplementation((data, width) => width === 200 ? chunk(0) : width === 180 ? chunk(1) : null);
  const remaining = [chunk(2), chunk(3)];
  scanPageAlignedImage.mockReturnValue(remaining.map(code => ({ code })));
  let result;
  for (let i = 0; i < 15 && !result?.codes; i++) result = frame(scan);
  expect(result).toEqual({ codes: remaining });
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
});

it("keeps every fallback reachable when a learned strategy stops working", () => {
  const scan = createQrFrameScanner();
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(chunk());
  frame(scan); frame(scan);
  jsQR.mockClear();
  for (let i = 0; i < 10; i++) expect(frame(scan)).toBeNull();
  expect(jsQR).toHaveBeenCalledTimes(9);
  expect(widths()).toEqual([180, 200, 250, 300, 200, 200, 200, 180, 250]);
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
  expect(scanPageAlignedImage).toHaveBeenCalledWith(
    { data: pixels, width: 200, height: 200 }, { deep: false });
});

it.each([
  { data: "https://example.test" }, { data: "QRED4:invalid" },
  { data: "QRED.ORG" }, { data: "", binaryData: [1, 2, 3] },
])("does not learn a preference from unrelated or malformed content: %j", code => {
  const scan = createQrFrameScanner();
  jsQR.mockReturnValue(code);
  for (let i = 0; i < 10; i++) frame(scan);
  expect(widths().slice(0, 4)).toEqual([200, 180, 250, 300]);
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(1);
});

// Live scans must yield to the latest framing. Leave exhaustive refinement
// to selected or captured photos and return the current frame’s whole batch.
it("reuses shallow page alignment and returns only the current frame's batch", () => {
  const scan = createQrFrameScanner();
  const first = [chunk(0), chunk(1)], second = [chunk(2), chunk(3)];
  scanPageAlignedImage.mockReturnValueOnce(first.map(code => ({ code })))
    .mockReturnValueOnce(second.map(code => ({ code })));
  for (let i = 0; i < 9; i++) expect(frame(scan)).toBeNull();
  expect(frame(scan)).toEqual({ codes: first });
  const fresh = new Uint8ClampedArray(pixels.length).fill(80);
  expect(scan(fresh, 200, 200)).toEqual({ codes: second });
  expect(scanPageAlignedImage.mock.lastCall).toEqual([
    { data: fresh, width: 200, height: 200 }, { deep: false },
  ]);
  expect(scan(fresh, 200, 200)).toBeNull();
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(3);
});

it("continues exploring after a duplicate page-aligned batch even if its order changes", () => {
  const scan = createQrFrameScanner();
  const batch = [chunk(0), chunk(1)];
  scanPageAlignedImage.mockReturnValueOnce(batch.map(code => ({ code })))
    .mockReturnValueOnce([...batch].reverse().map(code => ({ code })));
  for (let i = 0; i < 11; i++) frame(scan);
  frame(scan);
  expect(scanPageAlignedImage).toHaveBeenCalledTimes(2);
  expect(jsQR.mock.lastCall.slice(1, 3)).toEqual([200, 200]);
});

it("forgets learned strategies on a resolution change and keeps sessions independent", () => {
  const scan = createQrFrameScanner();
  jsQR.mockReturnValueOnce(null).mockReturnValueOnce(chunk());
  frame(scan); frame(scan);
  frame(createQrFrameScanner());
  expect(vi.mocked(jsQR).mock.lastCall.slice(1, 3)).toEqual([200, 200]);
  frame(scan);
  expect(vi.mocked(jsQR).mock.lastCall.slice(1, 3)).toEqual([180, 180]);
  jsQR.mockReturnValueOnce(chunk());
  scan(new Uint8ClampedArray(240 * 240 * 4), 240, 240);
  scan(new Uint8ClampedArray(240 * 240 * 4), 240, 240);
  expect(vi.mocked(jsQR).mock.lastCall.slice(1, 3)).toEqual([240, 240]);
});

it("rejects invalid frames without consuming a retry", () => {
  const scan = createQrFrameScanner();
  expect(scan(new Uint8ClampedArray(), 0, 0)).toBeNull();
  expect(jsQR).not.toHaveBeenCalled();
  scan(new Uint8ClampedArray(200 * 200 * 4), 200, 200);
  expect(vi.mocked(jsQR).mock.lastCall.slice(1, 3)).toEqual([200, 200]);
  jsQR.mockReturnValueOnce(chunk());
  frame(scan);
  expect(scan(pixels, 240, 240)).toBeNull();
  frame(scan);
  expect(widths()).toEqual([200, 180, 180]);
});

// Retry navigation on just one fresh frame. Mask only a working copy,
// then discard the old position even when the camera moved.
it("uses one fresh frame to skip a navigation QR, then discards its old position", () => {
  const scan = createQrFrameScanner();
  const pixels = new Uint8ClampedArray(200 * 200 * 4);
  const location = { topLeftCorner: { x: 20, y: 20 }, topRightCorner: { x: 50, y: 20 },
    bottomLeftCorner: { x: 20, y: 50 }, bottomRightCorner: { x: 50, y: 50 } };
  jsQR.mockReturnValueOnce({ data: "HTTPS://QRED.ORG", location });
  scan(pixels, 200, 200);
  expect(jsQR).toHaveBeenCalledTimes(1);
  const nextFrame = new Uint8ClampedArray(pixels).fill(80);
  scan(nextFrame, 200, 200);
  expect(jsQR).toHaveBeenCalledTimes(2);
  const retry = jsQR.mock.lastCall[0];
  expect(retry[(25 * 200 + 25) * 4]).toBe(255);
  expect(retry[0]).toBe(80);
  expect(nextFrame.every(value => value === 80)).toBe(true);
  scan(nextFrame, 200, 200);
  expect(jsQR).toHaveBeenCalledTimes(3);
  expect(jsQR.mock.lastCall[0][(25 * 180 + 25) * 4]).toBe(80);
});

// Repeated chunks must yield to other scales and page recovery. Keep only
// the most recent 32 distinct payloads, refreshing a repeat without promoting
// its strategy. Otherwise two scales can keep promoting each other forever.
it("refreshes a repeated chunk and evicts the oldest untouched one at capacity", () => {
  const scan = createQrFrameScanner();
  const read = index => {
    const bytes = encodeChunk(new Uint8Array(32).fill(23), index, 33, Uint8Array.of(index));
    jsQR.mockReturnValueOnce({ data: "", binaryData: Array.from(bytes) });
    expect(frame(scan)?.binaryData).toEqual(Array.from(bytes));
  };
  for (let i = 0; i < 32; i++) read(i);
  expect(widths()).toEqual(Array(32).fill(200));
  read(0);  // Refresh zero, so one is now oldest.
  read(32); // New at 180, evicts one.
  read(0);  // Still remembered, yield to 200.
  read(1);  // Forgotten, prefer 200 again.
  frame(scan);
  expect(widths().slice(32)).toEqual([200, 180, 180, 200, 200]);
});

it("clears both the remembered payloads and pending navigation mask on a height change", () => {
  const scan = createQrFrameScanner();
  const entry = { data: "QRED.ORG", location: {
    topLeftCorner: { x: 20, y: 20 }, topRightCorner: { x: 50, y: 20 },
    bottomLeftCorner: { x: 20, y: 50 }, bottomRightCorner: { x: 50, y: 50 },
  } };
  jsQR.mockReturnValueOnce(chunk()).mockReturnValueOnce(entry).mockReturnValueOnce(chunk());
  frame(scan);
  frame(scan);
  const fresh = new Uint8ClampedArray(200 * 240 * 4).fill(72);
  scan(fresh, 200, 240);
  expect(jsQR.mock.lastCall[0]).toBe(fresh);
  expect(jsQR.mock.lastCall[0][(30 * 200 + 30) * 4]).toBe(72);
  scan(fresh, 200, 240);
  expect(jsQR.mock.lastCall.slice(1, 3)).toEqual([200, 240]);
});

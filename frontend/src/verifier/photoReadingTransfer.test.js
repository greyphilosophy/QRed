import { Buffer } from "node:buffer";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import QRCode from "qrcode";
import { afterEach, expect, it, vi } from "vitest";
import { createEntryQrSymbol, ENTRY_URL } from "../pdf/navigationQr.js";
import * as masking from "../qr/maskQrCode.js";
import { preparePhotoReading } from "./photoReading.js";

const scope = {};
vi.stubGlobal("self", scope);
await import("../qr/photoScan.worker.js");
vi.unstubAllGlobals();
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const width = 360, height = 240;
const pixels = canvas => canvas.getContext("2d").getImageData(0, 0, width, height).data;

function photograph() {
  const canvas = createCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#c8c8c8";
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = "black";
  for (const [symbol, x, y] of [[QRCode.create("EXAMPLE.ORG"), 180, 90], [createEntryQrSymbol(), 24, 24]]) {
    const { modules } = symbol;
    for (let row = 0; row < modules.size; row++) for (let col = 0; col < modules.size; col++)
      if (modules.get(row, col)) context.fillRect(x + col * 4, y + row * 4, 4, 4);
    context.fillRect(x - 1, y + 35, 1, 6);
  }
  return canvas;
}

// Run both ends of the worker protocol in process with real buffer transfers.
function connect(source, createElement, afterReply = () => {}) {
  const context = source.getContext("2d"), read = context.getImageData.bind(context);
  // Native canvas storage may be nontransferable in Node.
  vi.spyOn(context, "getImageData").mockImplementation((x, y, width, height) =>
    ({ data: new Uint8ClampedArray(read(x, y, width, height).data), width, height }));
  const buffers = {};
  vi.stubGlobal("document", { createElement });
  vi.stubGlobal("ImageData", ImageData);
  vi.stubGlobal("self", scope);
  vi.stubGlobal("Worker", class {
    postMessage(message, transfer) {
      buffers.sent = message.image.data;
      scope.postMessage = (reply, transfer) => {
        buffers.processed = reply.action?.image.data;
        const data = structuredClone(reply, { transfer });
        buffers.received = data.action?.image.data;
        this.onmessage({ data });
        afterReply();
      };
      scope.onmessage({ data: structuredClone(message, { transfer }) });
    }
    terminate() {}
  });
  return buffers;
}

// Contrast can erase faint writing. Transfer only a working copy and mask
// only a separate search raster. A copied stamp could otherwise hide words
// under it or erase nearby strokes before OCR sees them.
it("finds the navigation link behind an ordinary QR without masking either in the reading", async () => {
  const source = photograph(), original = Buffer.from(pixels(source));
  const mask = vi.spyOn(masking, "maskQrCode");
  const buffers = connect(source, () => createCanvas(1, 1));
  const { codes, canvas, qrTurns } = await preparePhotoReading(source);
  expect(qrTurns).toBe(0);
  expect(mask.mock.calls.map(call => call[3].data)).toEqual(["EXAMPLE.ORG", ENTRY_URL]);
  expect(codes.map(code => code.kind)).toEqual(["navigation"]);
  const search = mask.mock.calls[0][0];
  expect(mask.mock.calls[1][0]).toBe(search);
  expect(search).toHaveLength(original.length);
  expect(search.every(value => value === 0)).toBe(true);
  expect(buffers.sent.byteLength).toBe(0);
  expect(buffers.processed.byteLength).toBe(0);
  expect(buffers.received).toHaveLength(original.length);
  expect(buffers.received.every(value => value === 0)).toBe(true);
  expect(Buffer.from(pixels(source)).equals(original)).toBe(true);
  const expected = Buffer.from(original);
  expect(expected[0]).toBe(200);
  expected.fill(255, 0, 3);
  expect(Buffer.from(pixels(canvas)).equals(expected)).toBe(true);
});

// The returned page is already ours when allocation starts. Clear it even
// if creating or populating the canvas fails or cancellation wins the race.
it.each(["allocation", "resize", "write", "abort"])("clears returned pixels on %s failure", async phase => {
  const source = photograph(), original = Buffer.from(pixels(source)), controller = new AbortController();
  let height;
  const canvas = {
    get height() { return height; },
    set height(value) {
      if (phase === "resize" && value) throw new Error("resize");
      height = value;
    },
    getContext: () => ({ putImageData() { throw new Error("write"); } }),
  };
  const buffers = connect(source, () => {
    if (phase === "allocation") throw new Error("allocation");
    return canvas;
  }, () => { if (phase === "abort") controller.abort(); });
  const pending = preparePhotoReading(source, { signal: controller.signal });
  if (phase === "abort") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  else await expect(pending).rejects.toThrow(phase);
  expect(buffers.received).toHaveLength(original.length);
  expect(buffers.received.every(value => value === 0)).toBe(true);
  if (phase !== "allocation") expect([canvas.width, canvas.height]).toEqual([0, 0]);
  expect(Buffer.from(pixels(source)).equals(original)).toBe(true);
});

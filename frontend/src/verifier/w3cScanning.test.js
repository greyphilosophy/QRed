import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { PDFDocument } from "pdf-lib";
import QRCode from "qrcode";
import { afterEach, expect, it, vi } from "vitest";
import { decodeSeal } from "../qredVerifier.js";
import { createQRedSeals } from "../qredSealer.js";
import { qrPngBytes } from "../pdfClientSeal.js";
import { decodePhotoWithRecovery } from "../qr/decodePhotoRecovery.js";
import { actionTexts } from "../qr/photoScanActions.js";
import { createQrFrameScanner, scanQrImage } from "../qr/scanQrImage.js";
import { qrFrameAction } from "../qr/decodePhoto.js";
import { isVcQrText } from "../qr/qrPayload.js";
import { readFixture, unpaddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { createPdfFileCheck } from "./pdfFileCheck.js";
import { digest } from "./testSupport/sealingOcrTrace.js";

afterEach(() => vi.unstubAllGlobals());

async function standaloneQr() {
  const image = await loadImage(readFixture("w3c-birth-certificate", "example-1-qr.gif"));
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas;
}

function checkText(text) {
  expect(isVcQrText(text)).toBe(true);
  expect(decodeSeal(text)).toBeNull();
  // Base45 uses spaces as data. Normalization breaks the signed credential.
  expect(text).toContain("  ");
  expect(digest(text)).toBe("f8b57d0da2369fa31ae5ce2d25601ee9c5f120dc0c638b8f0bf6851082dfa31a");
}

it("preserves Example 1 through live close-up and saved-photo scanning without collecting a native seal", async () => {
  const canvas = await standaloneQr();
  const frame = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  const original = digest(frame.data);
  const live = createQrFrameScanner({ sealOnly: true });
  const result = qrFrameAction(frame, live(frame.data, frame.width, frame.height), { returnPayload: true });
  expect(result.status).toBe("found");
  checkText(result.text);
  const progress = vi.fn(), stages = [];
  const photo = await decodePhotoWithRecovery(frame, { returnPayload: true, onProgress: progress,
    onStage: ({ stage }) => stages.push(stage) });
  expect(photo).toEqual(result);
  expect(progress).not.toHaveBeenCalled();
  expect(stages).not.toContain("general-qr");
  expect(digest(frame.data)).toBe(original);
});

// A visible VC can be the first symbol found on a page with a second code.
// Use the ordinary pass's second attempt to check a masked copy before
// choosing a credential. The original image belongs to the review screen.
it.each(["credential", "seal"])("checks the QR next to a VC when it is another %s", async kind => {
  const { seals } = await createQRedSeals({ ...unpaddedDemoKeys, content: "Fictional duplicate",
    timestamp: "2026-10-24T12:00:00Z" });
  const second = kind === "seal" ? await qrPngBytes(seals[0]) : await QRCode.toBuffer("VC1-RXYZ", { width: 186 });
  const context = createCanvas(640, 800).getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, 640, 800);
  context.drawImage(await standaloneQr(), 454, 614);
  context.drawImage(await loadImage(second), 20, 40, 280, 280);
  const frame = context.getImageData(0, 0, 640, 800), original = digest(frame.data);
  checkText(scanQrImage(frame.data, 640, 800)?.data);
  const action = await decodePhotoWithRecovery(frame, { returnPayload: true });
  if (kind === "seal") expect(action).toEqual({ status: "found", text: seals[0] });
  else expect(action).toMatchObject({ status: "feedback", message: expect.stringContaining("Multiple credentials") });
  expect(digest(frame.data)).toBe(original);
});

it("routes a single visible credential from a rendered PDF with the original unmasked page", async () => {
  const barcode = await standaloneQr(), pdf = await PDFDocument.create();
  const page = pdf.addPage([190, 128]);
  page.drawImage(await pdf.embedPng(barcode.toBuffer("image/png")), { x: 83, y: 12, width: 93, height: 93 });
  const file = new Blob([await pdf.save()], { type: "application/pdf" });
  vi.stubGlobal("ImageData", ImageData);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const onComplete = vi.fn(), onCredential = vi.fn((text, frame) => {
    const { width, height } = frame;
    const pixels = frame.getContext("2d").getImageData(0, 0, width, height);
    return { text, width, height, recovered: scanQrImage(pixels.data, width, height)?.data };
  });
  const check = createPdfFileCheck({ onCredential, onComplete });
  try {
    await check.openFile(file);
    expect(onCredential, check.getSnapshot().status).toHaveBeenCalledOnce();
    const { text, width, height, recovered } = onCredential.mock.results[0].value;
    checkText(text);
    expect([width, height]).toEqual([380, 256]);
    expect(recovered).toBe(text);
    expect(onComplete).not.toHaveBeenCalled();
    expect(check.hasSource()).toBe(false);
    expect(check.getSnapshot()).toMatchObject({ busy: false, proof: null, receiptStatus: null, status: "" });
  } finally { check.dispose(); }
}, 15000);

async function pdf417Frame(name, rotated = false) {
  const image = await loadImage(readFixture("w3c-pdf417", name + ".png"));
  const ctx = createCanvas(rotated ? image.height : image.width, rotated ? image.width : image.height).getContext("2d");
  if (rotated) { ctx.translate(image.height, 0); ctx.rotate(Math.PI / 2); }
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
}

it.each(["birth", "license"])("hands off the %s PDF417 from real pixels in both camera orientations", async kind => {
  for (const rotated of [false, true]) {
    const frame = await pdf417Frame(kind, rotated), original = digest(frame.data);
    const live = createQrFrameScanner({ sealOnly: true });
    const action = qrFrameAction(frame, live(frame.data, frame.width, frame.height), { returnPayload: true });
    expect(action.status).toBe("found");
    if (kind === "birth") checkText(action.text);
    else expect(action.text.startsWith("@\n\x1e\rANSI ")).toBe(true);
    expect(await decodePhotoWithRecovery(frame, { returnPayload: true, sealOnly: true })).toEqual(action);
    expect(digest(frame.data)).toBe(original);
  }
});

// A dark, textured surface can look like barcode bars after local thresholding.
// The whole photo must still yield the same credential as the isolated symbol.
it("reads a license on a textured surface and gives a nearby QRed seal priority", async () => {
  const barcode = await pdf417Frame("license");
  const expected = qrFrameAction(barcode, null, { returnPayload: true });
  expect(expected.status).toBe("found");
  const ctx = createCanvas(1000, 1100).getContext("2d");
  const surface = ctx.createImageData(1000, 1100);
  let seed = 1;
  for (let i = 0; i < surface.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    surface.data.fill(seed >>> 26, i, i + 3);
    surface.data[i + 3] = 255;
  }
  ctx.putImageData(surface, 0, 0);
  ctx.fillStyle = "#ddd";
  ctx.fillRect(30, 250, 940, 580);
  ctx.putImageData(barcode, 45, 385);
  const frame = ctx.getImageData(0, 0, 1000, 1100), original = digest(frame.data);
  expect(qrFrameAction(frame, null, { returnPayload: true })).toEqual(expected);
  // Exercise completed layout inspection independent of CPU load. An interrupted
  // inspection deliberately retains the deep search under the real deadline.
  vi.stubGlobal("performance", { now: () => 0 });
  const stages = [];
  expect(await decodePhotoWithRecovery(frame, { returnPayload: true,
    onStage: ({ stage }) => stages.push(stage) })).toEqual(expected);
  expect(stages).toContain("ordinary-qr");
  expect(stages).not.toContain("page-aligned");
  expect(digest(frame.data)).toBe(original);

  const { seals } = await createQRedSeals({ ...unpaddedDemoKeys, content: "Fictional card enclosure",
    timestamp: "2026-10-24T12:00:00Z" });
  ctx.drawImage(await loadImage(await qrPngBytes(seals[0])), 360, 730, 280, 280);
  const mixed = ctx.getImageData(0, 0, 1000, 1100);
  expect(qrFrameAction(mixed, null, { returnPayload: true })).toEqual(expected);
  expect(actionTexts(await decodePhotoWithRecovery(mixed, { returnPayload: true }))).toEqual([seals[0]]);
}, 20000);

it("verifies exactly the license fields selected by the W3C index", async () => {
  const { verifyLicenseCredential } = await import("../vc/verify.js");
  const frame = await pdf417Frame("license");
  const { text } = await decodePhotoWithRecovery(frame, { returnPayload: true });
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected fetch"); }));
  const result = await verifyLicenseCredential(text);
  expect(result.proofValid).toBe(true);
  expect(result.issuerTrusted).toBe(false);
  expect(result.statusEntries.map(({ purpose, index }) => [purpose, index])).toEqual([
    ["revocation", 8321], ["suspension", 8321], ["refresh", 8321],
  ]);
  expect(result.status.map(item => item.state)).toEqual(["unavailable", "unavailable", "unavailable"]);
  expect(result.fields.map(f => f.id).sort()).toEqual(["DAC", "DAQ", "DCS"]);
  expect(result.unsigned).toContainEqual(expect.objectContaining({ id: "DBB", value: "04191988" }));
  for (const [from, to] of [["DACJOHN", "DACJANE"], ["DCSSMITH", "DCSJONES"], ["DAQF987654321", "DAQF987654322"]]) {
    expect(await verifyLicenseCredential(text.replace(from, to))).toEqual({ proofValid: false });
  }
  const changed = await verifyLicenseCredential(text.replace("DBB04191988", "DBB04191989"));
  expect(changed.proofValid).toBe(true);
  expect(changed.fields).toEqual(result.fields);
  expect(changed.unsigned).toContainEqual(expect.objectContaining({ id: "DBB", value: "04191989" }));
  for (const malformed of [text.replace("ZZ0275", "ZZ0274"), text.replace("DL0041", "DL0042"),
    text.replace("DADNONE", "DACNONE"), text.replace("DACJOHN", "ZZXJOHN"), text + "X"]) {
    await expect(verifyLicenseCredential(malformed)).rejects.toThrow();
  }
  const plain = await verifyLicenseCredential(text.slice(0, 19) + "01DL00310234" + text.slice(41, 275));
  expect(plain).toEqual({ noCredential: true, barcodeFields: expect.arrayContaining([
    expect.objectContaining({ id: "DBB", value: "04191988" }), expect.objectContaining({ id: "DAQ", value: "F987654321" }),
  ]) });
  expect(plain.barcodeFields.map(field => field.id)).not.toContain("DDE");
  expect(fetch).not.toHaveBeenCalled();
}, 15000);

it("keeps two distinct PDF417 credentials out of a single review", async () => {
  const ctx = createCanvas(1000, 760).getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, 1000, 760);
  ctx.putImageData(await pdf417Frame("license"), 10, 10);
  ctx.putImageData(await pdf417Frame("birth"), 10, 405);
  const action = await decodePhotoWithRecovery(ctx.getImageData(0, 0, 1000, 760), { returnPayload: true, sealOnly: true });
  expect(action).toMatchObject({ status: "feedback", message: expect.stringContaining("Multiple credentials") });
  const batch = await decodePhotoWithRecovery(ctx.getImageData(0, 0, 1000, 760),
    { returnPayload: true, allowCredentialBatch: true });
  expect(batch.status).toBe("credentials");
  expect(new Set(batch.texts).size).toBe(2);
});

it("preserves numeric SMART Health Card segments from camera, photo and a one-page PDF", async () => {
  const text = "shc:/" + "1234567890".repeat(120);
  const image = await loadImage(await QRCode.toBuffer(text, { width: 420 }));
  const context = createCanvas(420, 420).getContext("2d");
  context.drawImage(image, 0, 0);
  const frame = context.getImageData(0, 0, 420, 420);
  const scanner = createQrFrameScanner({ sealOnly: true });
  const action = { status: "found", text };
  expect(qrFrameAction(frame, scanner(frame.data, 420, 420), { returnPayload: true })).toEqual(action);
  expect(await decodePhotoWithRecovery(frame, { returnPayload: true })).toEqual(action);

  const pdf = await PDFDocument.create();
  pdf.addPage([250, 250]).drawImage(await pdf.embedPng(context.canvas.toBuffer("image/png")),
    { x: 20, y: 20, width: 210, height: 210 });
  vi.stubGlobal("ImageData", ImageData);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const onComplete = vi.fn(), onCredential = vi.fn();
  const check = createPdfFileCheck({ onCredential, onComplete });
  try {
    await check.openFile(new Blob([await pdf.save()], { type: "application/pdf" }));
    expect(onCredential).toHaveBeenCalledWith(text, null);
    expect(onComplete).not.toHaveBeenCalled();
    expect(check.hasSource()).toBe(false);
  } finally { check.dispose(); }
}, 15000);

// Adjacent codes with identical module sizes confuse the whole-frame finder.
// Exercise the coarser retry and keep unrelated cards out of one review.
it.each(["chunk", "other"])("checks an adjacent SMART Health Card %s before routing a page", async kind => {
  const texts = ["shc:/1/2/2021", kind === "chunk" ? "shc:/2/2/2122" : "shc:/2122"];
  const context = createCanvas(600, 400).getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, 600, 400);
  for (const [index, text] of texts.entries()) {
    context.drawImage(await loadImage(await QRCode.toBuffer(text, { width: 240 })), 20 + 320 * index, 80);
  }
  const frame = context.getImageData(0, 0, 600, 400);
  const action = await decodePhotoWithRecovery(frame, { returnPayload: true });
  if (kind === "chunk") expect(action).toEqual({ status: "found-multiple", texts: expect.arrayContaining(texts) });
  else expect(action).toMatchObject({ status: "feedback", message: expect.stringContaining("Multiple credentials") });

  const pdf = await PDFDocument.create();
  pdf.addPage([300, 200]).drawImage(await pdf.embedPng(context.canvas.toBuffer("image/png")),
    { x: 0, y: 0, width: 300, height: 200 });
  vi.stubGlobal("ImageData", ImageData);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const onComplete = vi.fn(), onCredential = vi.fn();
  const check = createPdfFileCheck({ onCredential, onComplete });
  try {
    await check.openFile(new Blob([await pdf.save()], { type: "application/pdf" }));
    if (kind === "chunk") expect(onCredential).toHaveBeenCalledWith(expect.arrayContaining(texts), null);
    else {
      expect(onCredential).not.toHaveBeenCalled();
      expect(check.getSnapshot().status).toContain("Multiple credentials");
    }
    expect(onComplete).not.toHaveBeenCalled();
    expect(check.hasSource()).toBe(false);
  } finally { check.dispose(); }
}, 15000);

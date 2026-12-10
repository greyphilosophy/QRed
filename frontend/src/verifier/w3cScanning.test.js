import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { PDFDocument } from "pdf-lib";
import QRCode from "qrcode";
import { afterEach, expect, it, vi } from "vitest";
import { decodeSeal } from "../qredVerifier.js";
import { createQRedSeals } from "../qredSealer.js";
import { qrPngBytes } from "../pdfClientSeal.js";
import { decodePhotoWithRecovery } from "../qr/decodePhotoRecovery.js";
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

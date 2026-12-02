import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import process from "node:process";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import QRCode from "qrcode";
import { PDFDocument, rgb } from "pdf-lib";
import { afterAll, describe, expect, it } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createQRedQrData } from "../qredQr.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { stampWatermarks } from "../pdf/watermark.js";
import { renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { decodePhoto } from "./decodePhoto.js";
import { shadowedPrint } from "./testSupport/shadowedPrint.js";
import { bannerReference, framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const workshopDirectory = "../tests/fixtures/workshop/";
const workshopExpected = JSON.parse(readFileSync(workshopDirectory + "expected.json", "utf8"));
const workshopKey = readFileSync(workshopDirectory + "demo-public-key.txt", "utf8").trim();
const testKeys = {
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q",
  privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
};
const wrongKey = "Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI";
const workshopPhoto = name => {
  const image = jpeg.decode(readFileSync(`${workshopDirectory}photos/${name}.jpg`), { useTArray: true });
  return { width: image.width, height: image.height, data: image.data };
};

async function doubleBar() {
  const pdf = await PDFDocument.load(readFileSync("../tests/fixtures/black-banner/QRed_Black_Bar_Test.pdf"));
  const page = pdf.getPage(0), center = 792 - 353;
  for (const y of [center - 22, center + 11]) {
    page.drawRectangle({ x: 42, y, width: 528, height: 11, color: rgb(0, 0, 0) });
  }
  await stampWatermarks(pdf, [{ pageAligned: true,
    boxes: [{ x: 54, y: 54, width: 504, height: 684 }] }], [bannerReference]);
  return withPdfDocument(new Blob([await pdf.save()]), document => renderPdfPage(document, 1, 2));
}

function workshopCase(image, record) {
  return { image, expectedDigests: workshopExpected[record].sealDigests,
    publicKey: workshopKey, pageHash: workshopExpected[record].pageHash };
}

const cases = [
  ...[{ id: "bar-22-soft", render: () => renderBanner("normal") },
    { id: "bar-44-soft", render: doubleBar }].map(({ id, render }) => ({ id,
    prepare: async () => ({ image: framedBanner(simulatePrintPhoto(await render())),
      expectedDigests: bannerReference.seals.map(digest), publicKey: bannerReference.publicKey }),
  })),
  { id: "curved-shadowed", prepare: async () => {
    const content = "Synthetic bowed print. ".repeat(40).trimEnd();
    const { seals } = await createQRedSeals({ ...testKeys, content, encodingStrategy: "plaintext",
      timestamp: "2026-11-04T12:00:00Z" });
    const symbol = QRCode.create([{ data: createQRedQrData(seals[0]).payloadBytes, mode: "byte" }],
      { version: 31, errorCorrectionLevel: "L" });
    return { image: shadowedPrint(symbol, 8, { bow: .03 }), expectedDigests: seals.map(digest),
      publicKey: testKeys.publicKey, content };
  } },
  { id: "compact-statement", prepare: () => workshopCase(workshopPhoto("statement-1-straight"), "statement-1") },
  { id: "compact-relocated", prepare: () => {
    const source = workshopPhoto("statement-1-straight"), width = 1500, height = 1900;
    const image = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
    // Only fixture construction knows the crop. The decoder receives the
    // complete image, with the same seal moved into its upper-right area.
    for (let y = 0; y < 600; y++) {
      const at = ((1590 + y) * source.width + 435) * 4;
      image.data.set(source.data.subarray(at, at + 600 * 4), ((210 + y) * width + 760) * 4);
    }
    return workshopCase(image, "statement-1");
  } },
  { id: "multipart-oblique", prepare: () => workshopCase(workshopPhoto("lot-register-oblique"), "lot-register") },
  { id: "dense-footer", prepare: () => {
    const png = PNG.sync.read(readFileSync("../tests/fixtures/compact-qr/invoice-full-300dpi.png"));
    return { image: { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) },
      // Pinned from the existing footer crop using plain jsQR, then verified
      // with the fixture key. The full-page dispatcher never sees this oracle.
      expectedDigests: ["55d5c2f1af810e1300d284590cb01f363365653c423b37d6c12b0c27c6740273"],
      publicKey: testKeys.publicKey,
      pageHash: "a249c546f084dcdb5846e97c86a89e62319abf5064ac416211f308b5bd256f8c" };
  } },
  { id: "blank-page", prepare: () => ({
    image: framedBanner({ width: 640, height: 800, data: new Uint8ClampedArray(640 * 800 * 4).fill(255) }),
    expectedDigests: [],
  }) },
];

const records = [];
afterAll(() => {
  if (!process.env.QRED_ADAPTIVE_REPORT) return;
  writeFileSync(process.env.QRED_ADAPTIVE_REPORT, JSON.stringify({
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    trackedChanges: Boolean(execFileSync("git", ["status", "--porcelain", "--untracked-files=no"],
      { encoding: "utf8" }).trim()),
    node: process.version,
    note: "Single-run decoder timings including preparation; fixture rendering, image hashing and signature verification are excluded. Synthetic optical inputs, not a phone benchmark or OCR comparison.",
    cases: records,
  }, null, 2) + "\n");
});

describe("method selection across optical fixture families", () => {
  it.each(cases)("$id", async ({ id, prepare }) => {
    const fixture = await prepare(), { image } = fixture;
    const before = digest(image.data), stages = [], checkpoints = [], decisions = [];
    const started = performance.now();
    // Every case enters the actual still-photo dispatcher with only pixels.
    // Expected bytes, document content and keys are assertion oracles only.
    const result = decodePhoto(image, { returnPayload: true,
      onStage: stage => stages.push(stage),
      onProgress: action => checkpoints.push(action.texts.length),
      onDecision: ({ stage, decision, reason, elapsedMs }) => decisions.push({ stage, decision, reason, elapsedMs }),
    });
    const elapsedMs = Math.round(performance.now() - started);
    const seals = result.texts ?? (result.text ? [result.text] : []);
    const recovered = seals.map(digest).sort(), expected = [...fixture.expectedDigests].sort();
    const verified = fixture.publicKey ? await verifyQRedSeals(seals, fixture.publicKey) : null;
    const rejected = fixture.publicKey ? await verifyQRedSeals(seals, wrongKey) : null;
    const record = { id, width: image.width, height: image.height, imageDigest: before,
      expectedSealCount: expected.length, recoveredSealCount: recovered.length,
      exactPayload: JSON.stringify(recovered) === JSON.stringify(expected),
      signatureValid: verified?.signature_valid ?? null, wrongKeyRejected: rejected ? rejected.status === "INVALID" : null,
      inputUnchanged: digest(image.data) === before, status: result.status, elapsedMs, stages, checkpoints, decisions };
    records.push(record);
    console.log("ADAPTIVE_SCAN_RESULT", JSON.stringify(record));
    expect(recovered, JSON.stringify(record)).toEqual(expected);
    expect(record.inputUnchanged).toBe(true);
    if (id === "multipart-oblique") expect(checkpoints).toEqual([1, 2, 3, 4]);
    if (fixture.publicKey) {
      expect(verified).toMatchObject({ status: "VALID", signature_valid: true,
        ...(fixture.pageHash ? { page_hash: fixture.pageHash } : {}),
        ...(fixture.content ? { content: fixture.content } : {}),
      });
      expect(rejected.status).toBe("INVALID");
    } else {
      expect(result.status).toBe("feedback");
    }
  }, 75_000);
});

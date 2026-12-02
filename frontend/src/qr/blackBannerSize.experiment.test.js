import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import process from "node:process";
import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument, rgb } from "pdf-lib";
import { stampWatermarks } from "../pdf/watermark.js";
import { renderPdfPage, withPdfDocument } from "../pdf/readPdfText.js";
import { simulatePrintPhoto } from "../pdf/watermarkPreflight.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { decodePhoto } from "./decodePhoto.js";
import { bannerReference, framedBanner, renderBanner } from "./testSupport/blackBannerFixture.js";

// Keep the same payload, QR mask/version, location and caption. Extend only
// the black fill above and below the original 22 pt band before stamping.
async function renderDoubleBanner() {
  const pdf = await PDFDocument.load(readFileSync("../tests/fixtures/black-banner/QRed_Black_Bar_Test.pdf"));
  const page = pdf.getPage(0), center = 792 - 353;
  for (const y of [center - 22, center + 11]) {
    page.drawRectangle({ x: 42, y, width: 528, height: 11, color: rgb(0, 0, 0) });
  }
  await stampWatermarks(pdf, [{ pageAligned: true,
    boxes: [{ x: 54, y: 54, width: 504, height: 684 }] }], [bannerReference]);
  return withPdfDocument(new Blob([await pdf.save()]), document => renderPdfPage(document, 1, 2));
}

const records = [];
const cases = [
  { label: "original", heightPt: 22, render: () => renderBanner("normal") },
  { label: "double", heightPt: 44, render: renderDoubleBanner },
  { label: "existing-tall", heightPt: 48, render: () => renderBanner("tall") },
].flatMap(fixture => [false, true].map(softened => ({ ...fixture, softened })));

afterAll(() => {
  if (!process.env.QRED_BAR_REPORT) return;
  writeFileSync(process.env.QRED_BAR_REPORT, JSON.stringify({
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    trackedChanges: Boolean(execFileSync("git", ["status", "--porcelain", "--untracked-files=no"],
      { encoding: "utf8" }).trim()),
    fixture: "Fictional black-banner notice; fixed signed watermark",
    widthPt: 528, centerFromTopPt: 353, rasterDpi: 144,
    note: "Synthetic single-run decoder timings; not a physical printer/phone benchmark. No OCR comparison is performed.",
    cases: records,
  }, null, 2) + "\n");
});

describe("black-bar height through the still-photo decoder", () => {
  it.each(cases)("$label ($heightPt pt), softened=$softened", async fixture => {
    const image = await fixture.render();
    const input = framedBanner(fixture.softened ? simulatePrintPhoto(image) : image);
    const original = input.data.slice(), stages = [];
    // Only pixels enter the decoder. Expected payload and the test public key
    // are used below to assess the result, never to guide optical recovery.
    const started = performance.now();
    const result = decodePhoto(input, { returnPayload: true, onStage: stage => stages.push(stage) });
    const elapsedMs = Math.round(performance.now() - started);
    const seals = result.texts ?? (result.text ? [result.text] : []);
    const exact = seals.length === bannerReference.seals.length &&
      seals.every((seal, index) => seal === bannerReference.seals[index]);
    const verified = exact ? await verifyQRedSeals(seals, bannerReference.publicKey) : null;
    const record = { label: fixture.label, heightPt: fixture.heightPt,
      softened: fixture.softened, status: result.status, exactPayload: exact,
      signatureValid: verified?.signature_valid === true, elapsedMs, stages };
    records.push(record);
    console.log("BLACK_BAR_RESULT", JSON.stringify(record));
    expect(seals, JSON.stringify(record)).toEqual(bannerReference.seals);
    expect(verified).toMatchObject({ status: "VALID", signature_valid: true });
    // The enlarged bars must avoid the expensive late recovery route. The
    // softened original still needs measured alignment after this probe.
    // Keep elapsed times observational instead of asserting a host speed.
    if (fixture.heightPt >= 44) {
      expect(stages.at(-1)?.stage, JSON.stringify(record)).toBe("page-aligned-preview");
    }
    expect(Buffer.from(input.data).equals(Buffer.from(original))).toBe(true);
  }, 75000);
});

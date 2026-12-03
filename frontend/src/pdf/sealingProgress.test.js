import { PDFDocument } from "pdf-lib";
import { signAsync } from "@noble/ed25519";
import { expect, it, vi } from "vitest";
import { prepareAccountPdfSeal, sealPdfInBrowser } from "../pdfClientSeal.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { attestationMessage, decodeFixedBase64, pageCommitment } from "../attestation.js";
import { computeKeyId, decodeBase64Url, encodeBase64Url } from "../sealSignature.js";
import { finalPdfReceiptHeader, finalPdfReceiptMessage, finalPdfRecordRoot } from "../finalPdfReceiptFormat.js";
import { inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "./finalPdfReceipt.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };

async function blankPdf(pageCount = 2) {
  const pdf = await PDFDocument.create();
  for (let page = 0; page < pageCount; page++) pdf.addPage([612, 792]);
  return new File([await pdf.save()], "progress.pdf", { type: "application/pdf" });
}

it("reports real source pages and stages while producing a valid two-page sealed document", async () => {
  const events = [];
  const result = await sealPdfInBrowser({ file: await blankPdf(), ...keys,
    pageScalingStrategy: "seal-sheets", onProgress: event => events.push(event) });
  expect(events[0]).toEqual({ stage: "preparing" });
  expect(events.filter(event => event.stage === "reading")).toEqual([
    { stage: "reading", pageNumber: 1, pageCount: 2 },
    { stage: "reading", pageNumber: 2, pageCount: 2 },
  ]);
  expect([...new Set(events.map(event => event.stage))]).toEqual([
    "preparing", "reading", "signing", "placing", "saving",
  ]);
  expect(events.at(-1)).toEqual({ stage: "saving" });
  for (const event of events) {
    expect(Object.keys(event).every(key => ["stage", "pageNumber", "pageCount"].includes(key))).toBe(true);
    // Appended seal-sheet counters must never masquerade as original pages.
    if (event.stage === "placing") expect(event).toEqual({ stage: "placing" });
  }
  expect(result.sheetCount).toBe(1);
  expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(3);
  const verified = await verifyQRedSeals(result.sheetSeals, keys.publicKey);
  expect(verified.status).toBe("VALID");
  expect(verified.pages).toHaveLength(2);
  expect(verified.pages.map(page => page.page_number)).toEqual([1, 2]);
});

it("allows queued cancellation between source pages before any signing or output", async () => {
  const controller = new AbortController(), events = [];
  await expect(sealPdfInBrowser({ file: await blankPdf(), ...keys,
    pageScalingStrategy: "seal-sheets", signal: controller.signal,
    onProgress(event) {
      events.push(event);
      // A user click also arrives as a task, not in the synchronous callback.
      if (event.stage === "reading" && event.pageNumber === 2) setTimeout(() => controller.abort(), 0);
    },
  })).rejects.toMatchObject({ name: "AbortError" });
  expect(events.at(-1)).toEqual({ stage: "reading", pageNumber: 2, pageCount: 2 });
  expect(events.some(event => ["signing", "placing", "saving"].includes(event.stage))).toBe(false);
});

it("uses the active account signal and callback after the preparation request ends", async () => {
  const preparation = new AbortController(), preparing = [];
  const prepared = await prepareAccountPdfSeal({ file: await blankPdf(1), pageScalingStrategy: "seal-sheets",
    signal: preparation.signal, onProgress: event => preparing.push(event) });
  const keyId = await computeKeyId(keys.publicKey);
  const receipts = await Promise.all(prepared.pages.map(async ({ content, metadata: page }) => {
    const metadata = { ...page, version: "4", key_id: keyId, timestamp: "2026-11-01T00:00:00.000Z",
      identity: { provider: "google", email: "test@example.test", name: "Progress Test", subject: "progress-test", name_source: "google" } };
    const signature = await signAsync(attestationMessage(metadata, await pageCommitment(metadata, content)), decodeBase64Url(keys.privateKey));
    return { ...metadata, public_key: keys.publicKey, signature: encodeBase64Url(signature) };
  }));
  const recordRoot = await finalPdfRecordRoot(receipts.map(receipt => decodeFixedBase64(receipt.signature, 64)));
  const signFinalPdf = vi.fn(async request => {
    expect(request).toMatchObject({ originalPages: 1, finalPages: 2 });
    const header = finalPdfReceiptHeader({ mode: 4, keyId, pdfLength: request.pdfLength,
      originalPages: receipts.length, finalPages: request.finalPages, recordRoot });
    const signature = await signAsync(finalPdfReceiptMessage(header, decodeFixedBase64(request.pdfDigest, 32)), decodeBase64Url(keys.privateKey));
    return { key_id: keyId, timestamp: receipts[0].timestamp, identity: receipts[0].identity,
      signature: encodeBase64Url(signature) };
  });
  const preparationEvents = preparing.length;
  preparation.abort();
  const cancelled = new AbortController(), cancelledEvents = [];
  await expect(prepared.finish(receipts, { signFinalPdf, signal: cancelled.signal, onProgress(event) {
    cancelledEvents.push(event);
    setTimeout(() => cancelled.abort(), 0);
  } })).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelledEvents).toEqual([{ stage: "signing" }]);
  expect(signFinalPdf).not.toHaveBeenCalled();

  const active = new AbortController(), finishing = [];
  const result = await prepared.finish(receipts, {
    signFinalPdf, signal: active.signal, onProgress: event => finishing.push(event),
  });
  expect(preparing).toHaveLength(preparationEvents);
  expect(finishing[0]).toEqual({ stage: "signing" });
  expect(finishing.at(-1)).toEqual({ stage: "saving" });
  expect(signFinalPdf).toHaveBeenCalledOnce();
  const verified = await verifyQRedSeals(result.sheetSeals, "", { [keyId]: keys.publicKey });
  expect(verified.status).toBe("VALID");
  expect(verified.pages[0].identity_authenticated).toBe(true);
  const proof = await verifyFinalPdfReceipt(inspectFinalPdfReceipt(new Uint8Array(await result.blob.arrayBuffer())), {
    authorities: { [keyId]: keys.publicKey }, verifiedPages: verified.pages,
  });
  expect(proof.status).toBe("matched");
});

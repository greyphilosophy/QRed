import { beforeAll, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { createQRedSeals } from "../qredSealer.js";
import { verifySealCollection } from "../sealCollection.js";
import { attachFinalPdfReceipt, verifyFinalPdfReceipt } from "../pdf/finalPdfReceipt.js";
import { createPdfFileCheck } from "./pdfFileCheck.js";
import { createPageTextChecks } from "./pageTextChecks.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes",
  publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const summary = count => ({ pageCount: count, pagesWithSeals: count, sealCount: count, missingPages: [], failedPages: [] });
let base, delivered, seals;
beforeAll(async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([300, 400]).drawText("Friday", { x: 30, y: 300 });
  base = new Blob([await pdf.save()], { type: "application/pdf" });
  ({ seals } = await createQRedSeals({ ...keys, content: "Friday", timestamp: "2026-11-02T22:28:38.060Z",
    pageContext: { pageNumber: 1, pageCount: 1, documentRoot: "a1".repeat(32) } }));
  delivered = await attachFinalPdfReceipt(new Uint8Array(await base.arrayBuffer()), { ...keys,
    verifiedPages: await verifySealCollection(seals, keys.publicKey) });
});

function setup(options = {}) {
  let publicKey = keys.publicKey;
  const reader = { prepare: vi.fn().mockResolvedValue(), read: vi.fn(async () => [
    { text: "Friday", confidence: 99, bbox: { x0: 5, y0: 5, x1: 95, y1: 25 } },
  ]), dispose: vi.fn() };
  const renderPdf = vi.fn(async () => new Blob(["pixels"]));
  const checks = createPageTextChecks({ reader, renderPdf,
    open: async () => ({ width: 100, height: 100 }), createUrl: vi.fn(), revokeUrl: vi.fn() });
  const complete = vi.fn(({ results, images }) => checks.update(results, images.photos));
  const begin = vi.fn(() => checks.clear());
  const scan = vi.fn(async (_file, callbacks) => {
    for (const seal of seals) await callbacks.onSeal(seal, { width: 100, height: 100 }, { pdfPageNumber: 1 });
    return summary(1);
  });
  const control = createPdfFileCheck({ getPublicKey: () => publicKey, scan, onBegin: begin, onComplete: complete, ...options });
  return { control, checks, reader, renderPdf, complete, begin, scan, setKey: value => { publicKey = value; } };
}

it.each(["native seal", "receipt", "partial scan", "multiple credentials", "multiple pages", "cancelled"])(
  "keeps a PDF with %s out of single-credential verification", async mode => {
    const onCredential = vi.fn();
    const test = setup({ onCredential, scan: async (_file, callbacks) => {
      callbacks.onCredential?.("VC1-R0OR  ABC ", {});
      if (mode === "receipt") expect(callbacks.onCredential).toBeUndefined();
      if (mode === "cancelled") test.control.cancel();
      if (mode === "multiple credentials") callbacks.onCredential("VC1-R0OR  DEF ", {});
      if (mode === "native seal") await callbacks.onSeal(seals[0], null);
      return { ...summary(0), pageCount: mode === "multiple pages" ? 2 : 1,
        failedPages: mode === "partial scan" ? [{ pageNumber: 1, message: "QR scan limit reached" }] : [] };
    } });
    try {
      await test.control.openFile(mode === "receipt" ? delivered : base);
      expect(onCredential).not.toHaveBeenCalled();
      const state = test.control.getSnapshot();
      expect(state.busy).toBe(false);
      if (mode === "multiple credentials") expect(state.status).toContain("Multiple credentials");
      else if (mode === "cancelled") expect(state.status).toContain("stopped");
      else expect(test.complete).toHaveBeenCalledOnce();
    } finally { test.control.dispose(); test.checks.dispose(); }
  });

it("gates all captures before callbacks and authenticates an exact PDF without preparing or running OCR", async () => {
  const pending = deferred(), verify = vi.fn(async (...args) => { await pending.promise; return verifyFinalPdfReceipt(...args); });
  const test = setup({ verifyReceipt: verify });
  const opening = test.control.openFile(delivered);
  expect(test.begin).toHaveBeenCalledOnce();
  expect(test.control.getSnapshot()).toMatchObject({ busy: true, receiptStatus: "pending", proof: null });
  await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce());
  expect(test.complete).not.toHaveBeenCalled();
  expect(test.reader.prepare).not.toHaveBeenCalled(); expect(test.reader.read).not.toHaveBeenCalled();
  pending.resolve(); await opening;
  const state = test.control.getSnapshot();
  expect(state).toMatchObject({ busy: false, status: "", receiptStatus: "matched", proof: { status: "matched", originalPages: 1, finalPages: 1 } });
  expect(new Uint8Array(await state.proof.verifiedFile.arrayBuffer())).toEqual(new Uint8Array(await base.arrayBuffer()));
  expect(test.complete.mock.lastCall[0].results).toMatchObject([{ status: "VALID", signature_valid: true, metadata_authenticated: true }]);
  expect(test.complete.mock.lastCall[0].images.photos).toEqual([]);
  expect(test.reader.prepare).not.toHaveBeenCalled(); expect(test.renderPdf).not.toHaveBeenCalled();
  test.control.dispose(); test.checks.dispose();
});

it("preserves original bytes for lazy fallback OCR when the file has no receipt", async () => {
  const test = setup(); await test.control.openFile(base);
  expect(test.control.getSnapshot()).toMatchObject({ receiptStatus: "absent", proof: null });
  const capture = test.complete.mock.lastCall[0].images.photos[0];
  expect(capture).toMatchObject({ pdfPage: true, pdfPageNumber: 1 });
  expect(capture.file).toBeUndefined();
  expect(new Uint8Array(await capture.pdfFile.arrayBuffer())).toEqual(new Uint8Array(await base.arrayBuffer()));
  await vi.waitFor(() => expect(test.reader.read).toHaveBeenCalledOnce());
  expect(test.renderPdf.mock.calls[0][0]).toBe(capture.pdfFile);
  expect(test.renderPdf.mock.calls[0][1]).toBe(1);
  expect(test.checks.getSnapshot().pages[0].url).toBeNull();
  test.control.dispose(); test.checks.dispose();
});

it("revokes an exact result synchronously when a replacement has no seals", async () => {
  const test = setup(); await test.control.openFile(delivered);
  const waiting = deferred(); test.scan.mockReturnValueOnce(waiting.promise);
  const replacement = test.control.openFile(base);
  expect(test.control.getSnapshot().proof).toBeNull();
  expect(test.checks.getSnapshot().pages).toEqual([]);
  waiting.resolve({ ...summary(0), pageCount: 1, missingPages: [1] }); await replacement;
  expect(test.complete.mock.lastCall[0].seals).toEqual([]);
  expect(test.complete.mock.lastCall[0].results).toEqual([]);
  expect(test.control.getSnapshot()).toMatchObject({ proof: null, receiptStatus: "absent" });
  test.control.dispose(); test.checks.dispose();
});

it.each(["cancel", "clear", "dispose"])("discards a late successful proof after %s", async action => {
  const waiting = deferred(), entered = deferred();
  const test = setup({ verifyReceipt: async (...args) => { entered.resolve(); await waiting.promise; return verifyFinalPdfReceipt(...args); } });
  const opening = test.control.openFile(delivered); await entered.promise;
  test.control[action](); waiting.resolve(); await opening;
  expect(test.control.getSnapshot().proof).toBeNull(); expect(test.complete).not.toHaveBeenCalled();
  expect(test.reader.read).not.toHaveBeenCalled(); test.checks.dispose();
});

it("keeps a failed PDF read terminal on a key change and accepts a fresh upload", async () => {
  const test = setup();
  test.scan.mockImplementationOnce(async (_file, callbacks) => {
    await callbacks.onSeal(seals[0], null);
    throw new Error("Invalid PDF structure");
  });
  await test.control.openFile(delivered);
  const failed = test.control.getSnapshot();
  expect(failed).toMatchObject({ busy: false, receiptStatus: "error", status: "Could not read PDF seals: Invalid PDF structure" });
  // Changing the key cannot finish a failed scan or promote its partial record set.
  test.setKey("");
  await test.control.reverify();
  expect(test.control.getSnapshot()).toBe(failed);
  expect(test.control.hasSource()).toBe(false);
  expect(test.complete).not.toHaveBeenCalled();
  await test.control.openFile(delivered);
  expect(test.control.getSnapshot()).toMatchObject({ busy: false, receiptStatus: "untrusted" });
  expect(test.complete).toHaveBeenCalledOnce();
  test.control.dispose(); test.checks.dispose();
});

it("uses the latest key when a scan finishes without starting a second document", async () => {
  const waiting = deferred(), entered = deferred();
  const test = setup();
  test.scan.mockImplementationOnce(async (_file, callbacks) => {
    await callbacks.onSeal(seals[0], null);
    callbacks.onProgress({ pageNumber: 1, pageCount: 1 });
    entered.resolve();
    return waiting.promise;
  });
  test.setKey("");
  const opening = test.control.openFile(delivered);
  await entered.promise;
  const scanning = test.control.getSnapshot();
  test.setKey(keys.publicKey);
  await test.control.reverify();
  expect(test.control.getSnapshot()).toBe(scanning);
  expect(test.begin).toHaveBeenCalledOnce();
  waiting.resolve(summary(1));
  await opening;
  expect(test.control.getSnapshot()).toMatchObject({ busy: false, receiptStatus: "matched" });
  expect(test.scan).toHaveBeenCalledOnce();
  test.control.dispose(); test.checks.dispose();
});

it("rechecks retained upload records on key changes without reusing old proof or rescanning QR codes", async () => {
  const test = setup(); await test.control.openFile(delivered);
  test.setKey(""); const rechecking = test.control.reverify();
  expect(test.control.getSnapshot()).toMatchObject({ busy: true, proof: null });
  await rechecking;
  expect(test.control.getSnapshot()).toMatchObject({ receiptStatus: "untrusted", proof: null,
    status: "Found 1 QRed seal across 1 of 1 PDF pages." });
  expect(test.complete.mock.lastCall[0].results[0].status).toBe("UNVERIFIED");
  expect(test.reader.read).not.toHaveBeenCalled();
  test.setKey(keys.publicKey); await test.control.reverify();
  expect(test.control.getSnapshot()).toMatchObject({ receiptStatus: "matched", status: "" });
  expect(test.scan).toHaveBeenCalledOnce();
  expect(test.begin).toHaveBeenCalledOnce();
  test.control.dispose(); test.checks.dispose();
});

it("ignores an older proof completion after trust changes during verification", async () => {
  const entered = deferred(), waiting = deferred();
  const verify = vi.fn().mockImplementationOnce(async (...args) => {
    entered.resolve(); await waiting.promise; return verifyFinalPdfReceipt(...args);
  }).mockImplementation((...args) => verifyFinalPdfReceipt(...args));
  const test = setup({ verifyReceipt: verify });
  const opening = test.control.openFile(delivered); await entered.promise;
  test.setKey(""); await test.control.reverify();
  expect(test.control.getSnapshot()).toMatchObject({ proof: null, receiptStatus: "untrusted" });
  waiting.resolve(); await opening;
  expect(test.control.getSnapshot()).toMatchObject({ proof: null, receiptStatus: "untrusted" });
  expect(test.complete).toHaveBeenCalledOnce();
  expect(verify.mock.calls[0][1].signal.aborted).toBe(true);
  test.control.dispose(); test.checks.dispose();
});

it("retains more than sixteen fallback page associations without storing any raw image pixels", async () => {
  const groups = await Promise.all(Array.from({ length: 20 }, (_, index) => createQRedSeals({ ...keys, content: `Page ${index + 1}`,
    timestamp: "2026-11-02T22:28:38.060Z", pageContext: { pageNumber: index + 1, pageCount: 20, documentRoot: "b1".repeat(32) } })));
  const complete = vi.fn();
  const test = setup({ onComplete: complete, scan: async (_file, callbacks) => {
    for (const [index, group] of groups.entries()) for (const seal of group.seals) {
      await callbacks.onSeal(seal, { width: 5000, height: 5000 }, { pdfPageNumber: index + 1 });
    }
    return summary(20);
  } });
  await test.control.openFile(base);
  const photos = complete.mock.lastCall[0].images.photos;
  expect(photos).toHaveLength(20);
  expect(photos.map(photo => photo.pdfPageNumber)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  expect(new Set(photos.map(photo => photo.pdfFile)).size).toBe(1);
  expect(photos.every(photo => !photo.file && !photo.data && !photo.width)).toBe(true);
  test.control.dispose(); test.checks.dispose();
});

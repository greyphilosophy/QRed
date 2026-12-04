/* @vitest-environment jsdom */
import { webcrypto } from "node:crypto";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createQRedSeals } from "../qredSealer.js";
import { createDocumentBundle } from "../documentBundle.js";
import { verifySealCollection } from "../sealCollection.js";
import { decodeSeal } from "../qredVerifier.js";
import { createScanPhotoCollection, MAX_SCAN_PHOTO_BYTES, MAX_SCAN_PHOTOS, snapshotScanPhoto } from "./scanPhotos.js";

let seals, others;
const frame = { width: 1200, height: 1600 };
beforeAll(async () => {
  vi.stubGlobal("crypto", webcrypto);
  const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=" };
  ({ seals } = await createQRedSeals({ ...keys, content: "A".repeat(3000), encodingStrategy: "plaintext" }));
  others = await Promise.all(Array.from({ length: MAX_SCAN_PHOTOS + 1 }, async (_, i) =>
    (await createQRedSeals({ ...keys, content: `Synthetic page ${i}` })).seals[0]));
});
afterEach(() => vi.restoreAllMocks());

it("associates original scan images by page and seal, with no duplicate work", async () => {
  const changed = vi.fn(), snapshot = vi.fn(async () => new Blob(["pixels"], { type: "image/png" }));
  const collection = createScanPhotoCollection(changed, snapshot);
  await Promise.all([collection.capture(seals[1], frame), collection.capture(seals[1], frame)]);
  await collection.capture(others[0], frame);
  await collection.capture(seals[0], frame);
  await collection.capture("https://qred.org/", frame);
  await collection.capture(seals[0], frame);
  expect(snapshot).toHaveBeenCalledTimes(2);
  expect(snapshot).toHaveBeenCalledWith(frame);
  expect(changed.mock.lastCall[0].photos.map(({ documentId, chunkNumber }) => [documentId, chunkNumber])).toEqual([
    [decodeSeal(seals[1]).document_id, 1], [decodeSeal(others[0]).document_id, 0],
  ]);
});

it("keeps lazy PDF page associations when a later camera photo enters the bounded image collection", async () => {
  const changed = vi.fn(), collection = createScanPhotoCollection(changed, async () => new Blob(["camera"]));
  const pdfFile = new Blob(["PDF"]);
  collection.adopt({ photos: Array.from({ length: 20 }, (_, index) => ({ id: index + 1, key: `page-${index}`,
    documentId: `page-${index}`, pdfFile, pdfPageNumber: index + 1, pdfPage: true })) });
  await collection.capture(others[0], frame);
  expect(changed.mock.lastCall[0].photos.filter(photo => photo.pdfFile)).toHaveLength(20);
  expect(changed.mock.lastCall[0].photos.filter(photo => photo.file)).toHaveLength(1);
  expect(new Set(changed.mock.lastCall[0].photos.map(photo => photo.id)).size).toBe(21);
  expect(changed.mock.lastCall[0].notice).toBe("");
});

it("drops late encodings after clearing without blocking a new scan of the same seal", async () => {
  const resolve = [], changed = vi.fn();
  const collection = createScanPhotoCollection(changed, () => new Promise(done => resolve.push(done)));
  const old = collection.capture(seals[0], frame);
  collection.clear();
  const next = collection.capture(seals[0], frame);
  resolve[0]({ size: 1 }); await old;
  expect(changed.mock.lastCall[0].photos).toEqual([]);
  resolve[1]({ size: 2 }); await next;
  expect(changed.mock.lastCall[0].photos).toHaveLength(1);
  expect(changed.mock.lastCall[0].photos[0].file.size).toBe(2);
});

it("uses the latest opened PDF image for an existing seal and discards an older pending capture", async () => {
  const resolve = [], changed = vi.fn();
  const collection = createScanPhotoCollection(changed, () => new Promise(done => resolve.push(done)));
  const first = collection.capture(seals[0], frame);
  resolve[0]({ size: 1 }); await first;
  const stale = collection.capture(seals[0], frame, { replace: true });
  expect(changed.mock.lastCall[0].photos).toEqual([]);
  const latest = collection.capture(seals[0], frame, { replace: true });
  resolve[2]({ size: 3 }); await latest;
  resolve[1]({ size: 2 }); await stale;
  expect(changed.mock.lastCall[0].photos).toHaveLength(1);
  expect(changed.mock.lastCall[0].photos[0].file.size).toBe(3);
});

it("reports failed image capture without rejecting the seal or preventing retry", async () => {
  const changed = vi.fn(), snapshot = vi.fn().mockRejectedValueOnce(new Error("No canvas"))
    .mockResolvedValue({ size: 100 });
  const collection = createScanPhotoCollection(changed, snapshot);
  await expect(collection.capture(seals[0], frame)).resolves.toBeUndefined();
  expect(changed.mock.lastCall[0]).toMatchObject({ photos: [], notice: expect.stringContaining("seal is still collected") });
  await collection.capture(seals[0], frame);
  expect(changed.mock.lastCall[0].photos).toHaveLength(1);
});

it("a retake releases the old page image and rejects a late scan encoding", async () => {
  let finish;
  const changed = vi.fn(), collection = createScanPhotoCollection(changed, () => new Promise(resolve => { finish = resolve; }));
  const pending = collection.capture(seals[0], frame);
  const file = new Blob(["retake"], { type: "image/png" });
  collection.replacePage(decodeSeal(seals[0]).document_id, file);
  finish(new Blob(["stale"])); await pending;
  expect(changed.mock.lastCall[0].photos).toHaveLength(1);
  expect(changed.mock.lastCall[0].photos[0].file).toBe(file);
  collection.clear();
  expect(changed.mock.lastCall[0].photos).toEqual([]);
});

it.each([1, MAX_SCAN_PHOTO_BYTES / 2])("bounds retained image count and bytes (image size %s)", async size => {
  const changed = vi.fn();
  const collection = createScanPhotoCollection(changed, async () => ({ size }));
  for (const seal of others) await collection.capture(seal, frame);
  const { photos, notice } = changed.mock.lastCall[0];
  expect(photos.length).toBeLessThanOrEqual(MAX_SCAN_PHOTOS);
  expect(photos.reduce((sum, photo) => sum + photo.file.size, 0)).toBeLessThanOrEqual(MAX_SCAN_PHOTO_BYTES);
  expect(photos.at(-1).documentId).toBe(decodeSeal(others.at(-1)).document_id);
  expect(notice).toContain("Older scan images were released");
  collection.clear();
  expect(changed.mock.lastCall[0]).toEqual({ photos: [], notice: "" });
});

it("copies the unfiltered source synchronously, caps pixels, and releases the temporary canvas", async () => {
  const context = { fillRect: vi.fn(), drawImage: vi.fn() };
  let encoded, copy;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function(callback, type) {
    copy = this; encoded = callback; expect(type).toBe("image/png");
  });
  const source = document.createElement("canvas"); source.width = 6000; source.height = 4000;
  const pending = snapshotScanPhoto(source);
  expect(copy).not.toBe(source);
  expect(context.drawImage).toHaveBeenCalledWith(source, 0, 0, 3000, 2000);
  expect(copy.width * copy.height).toBe(6_000_000);
  const blob = new Blob(["original pixels"]); encoded(blob);
  await expect(pending).resolves.toBe(blob);
  expect(copy.width * copy.height).toBe(0);
  expect(source.width).toBe(6000);
});

it("replaces watermark photo aliases with originals routed from a bundle, including late encodings", async () => {
  const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" };
  const record = await createQRedSeals({ ...keys, content: "Original page. ".repeat(250), encodingStrategy: "plaintext",
    pageContext: { pageNumber: 1, pageCount: 1 } });
  const bundle = await createDocumentBundle([record]);
  const pages = await verifySealCollection([...record.seals, ...bundle.seals], keys.publicKey);
  const changed = vi.fn(), resolve = [];
  const collection = createScanPhotoCollection(changed, () => new Promise(done => resolve.push(done)));
  collection.bindResults(pages);
  const old = collection.capture(record.seals[0], frame);
  const next = collection.capture(bundle.seals[0], frame, { originalPage: true, documentId: pages[0].record_id, replace: true });
  resolve[0]({ size: 1 }); await old;
  expect(changed.mock.lastCall[0].photos).toEqual([]);
  resolve[1]({ size: 2 }); await next;
  expect(changed.mock.lastCall[0].photos).toMatchObject([{ documentId: pages[0].record_id, file: { size: 2 } }]);
  await collection.capture(bundle.seals[0], null, { replace: true });
  expect(changed.mock.lastCall[0].photos).toEqual([]);
});

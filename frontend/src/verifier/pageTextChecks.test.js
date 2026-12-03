import { expect, it, vi } from "vitest";
import { createPageTextChecks } from "./pageTextChecks.js";

const word = text => ({ text, confidence: 99, bbox: { x0: 5, y0: 5, x1: 95, y1: 25 } });
const page = (id, number, content = "Friday") => ({ document_id: id, key_id: "key", page_hash: id,
  status: "VALID", signature_valid: true, content, pdf: true, page_number: number, page_count: 2 });
const photo = (id, documentId, text = "Friday") => ({ id, documentId, file: { text } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
function setup(options = {}) {
  const reader = { prepare: vi.fn().mockResolvedValue(), read: vi.fn(async canvas => [word(canvas.text)]), dispose: vi.fn() };
  const open = vi.fn(async file => ({ width: 100, height: 100, text: file.text }));
  const createUrl = vi.fn(() => "blob:test"), revokeUrl = vi.fn();
  const checks = createPageTextChecks({ reader, open, createUrl, revokeUrl, ...options });
  return { reader, open, createUrl, revokeUrl, checks };
}

it("automatically checks all pages in order and keeps page 2's changed word", async () => {
  const { checks, reader, open } = setup();
  checks.update([page("one", 1), page("two", 2)], [photo(2, "two", "Monday"), photo(1, "one")]);
  await vi.waitFor(() => expect(checks.getSnapshot().pages.map(p => p.state)).toEqual(["matches", "differences"]));
  expect(reader.prepare).toHaveBeenCalledTimes(1);
  expect(reader.read.mock.calls[1][2]).toEqual({ text: "Friday", evidence: undefined, file: { text: "Monday" }, pageNumber: 2 });
  expect(checks.getSnapshot().pages[1].comparison.differences[0]).toMatchObject({ expected: "Friday", observed: "Monday" });
  expect((await open.mock.results[0].value).width).toBe(0);
  checks.dispose();
});

it("reads every lazy PDF page serially without retaining a PNG URL per completed page", async () => {
  const pdfFile = new Blob(["immutable PDF"]), renderPdf = vi.fn(async () => ({ text: "Friday" }));
  const reader = { prepare: vi.fn().mockResolvedValue(), read: vi.fn(async () => [word("Friday")]), dispose: vi.fn() };
  const createUrl = vi.fn(), open = vi.fn(async () => ({ width: 100, height: 100 }));
  const checks = createPageTextChecks({ reader, renderPdf, open, createUrl, revokeUrl: vi.fn() });
  const pages = Array.from({ length: 20 }, (_, index) => page(`pdf-${index}`, index + 1));
  checks.update(pages, pages.map((p, index) => ({ id: index + 1, documentId: p.document_id,
    pdfFile, pdfPageNumber: index + 1, pdfPage: true })));
  await vi.waitFor(() => expect(reader.read).toHaveBeenCalledTimes(20));
  expect(renderPdf.mock.calls.map(call => call[1])).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  expect(renderPdf.mock.calls.every(call => call[0] === pdfFile)).toBe(true);
  expect(checks.getSnapshot().pages.every(item => item.state === "matches" && item.url === null)).toBe(true);
  expect(createUrl).not.toHaveBeenCalled();
  checks.dispose();
});

it("aborts a lazy PDF render and ignores its late pixels when the check is cleared", async () => {
  const waiting = deferred(), renderPdf = vi.fn(() => waiting.promise);
  const reader = { prepare: vi.fn().mockResolvedValue(), read: vi.fn(), dispose: vi.fn() }, open = vi.fn();
  const checks = createPageTextChecks({ reader, renderPdf, open });
  checks.update([page("pdf", 1)], [{ id: 1, documentId: "pdf", pdfFile: new Blob(["PDF"]), pdfPageNumber: 1 }]);
  await vi.waitFor(() => expect(renderPdf).toHaveBeenCalledOnce());
  checks.clear(); expect(renderPdf.mock.calls[0][2].aborted).toBe(true);
  waiting.resolve(new Blob(["late raster"])); await waiting.promise;
  expect(open).not.toHaveBeenCalled(); expect(reader.read).not.toHaveBeenCalled();
  checks.dispose();
});

it("pauses during live scanning but checks a single captured page when scanning stops", async () => {
  const { checks, reader } = setup();
  const pages = [page("two", 2)], photos = [photo(1, "two", "Monday")];
  await checks.prepare();
  checks.update(pages, photos, { scanning: true });
  expect(reader.read).not.toHaveBeenCalled();
  checks.update(pages, photos);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("differences"));
  checks.dispose();
});

it("never compares unverified text and revokes evidence after an invalid key check", async () => {
  const { checks, reader, revokeUrl } = setup();
  const p = page("one", 1), photos = [photo(1, "one")];
  checks.update([{ ...p, status: "UNVERIFIED" }], photos);
  expect(reader.read).not.toHaveBeenCalled();
  checks.update([p], photos);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("matches"));
  checks.update([{ ...p, status: "INVALID" }], photos);
  expect(checks.getSnapshot().pages).toEqual([]);
  expect(revokeUrl).toHaveBeenCalledWith("blob:test");
  checks.dispose();
});

it("preserves completed checks across verification of another page and only reads the new page", async () => {
  const { checks, reader } = setup();
  const first = page("one", 1), photos = [photo(1, "one"), photo(2, "two")];
  checks.update([first], photos);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("matches"));
  checks.update([], photos, { verifying: true });
  checks.update([first, page("two", 2)], photos);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[1].state).toBe("matches"));
  expect(reader.read).toHaveBeenCalledTimes(2);
  checks.dispose();
});

it.each(["opening", "reading"])("discards a late %s result after clear and permits a new session", async stage => {
  const { checks, reader, open, createUrl, revokeUrl } = setup();
  const late = deferred();
  if (stage === "opening") open.mockReturnValueOnce(late.promise);
  else reader.read.mockReturnValueOnce(late.promise);
  checks.update([page("one", 1)], [photo(1, "one")]);
  await vi.waitFor(() => expect((stage === "opening" ? open : reader.read)).toHaveBeenCalled());
  checks.clear();
  late.resolve(stage === "opening" ? { width: 100, height: 100 } : [word("Friday")]);
  await late.promise;
  expect(checks.getSnapshot().pages).toEqual([]);
  expect(createUrl).toHaveBeenCalledTimes(stage === "reading" ? 1 : 0);
  expect(revokeUrl).toHaveBeenCalledTimes(stage === "reading" ? 1 : 0);
  checks.update([page("two", 2)], [photo(2, "two", "Monday")]);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("differences"));
  checks.dispose();
});

it("invalidates a superseded retake even when its previous OCR finishes late", async () => {
  const { checks, reader, revokeUrl } = setup(), late = deferred(), p = page("one", 1);
  reader.read.mockReturnValueOnce(late.promise);
  checks.update([p], [photo(1, "one")]);
  await vi.waitFor(() => expect(reader.read).toHaveBeenCalled());
  checks.update([p], [photo(2, "one", "Monday")]);
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("differences"));
  late.resolve([word("Friday")]); await late.promise;
  expect(checks.getSnapshot().pages[0].state).toBe("differences");
  checks.update([p], []);
  expect(checks.getSnapshot().pages[0].state).toBe("missing");
  expect(revokeUrl).toHaveBeenCalledWith("blob:test");
  checks.dispose();
});

it("discards progress from a cancelled reading", async () => {
  const { checks, reader } = setup(), pending = deferred();
  reader.read.mockReturnValueOnce(pending.promise);
  checks.update([page("one", 1)], [photo(1, "one")]);
  await vi.waitFor(() => expect(reader.read).toHaveBeenCalled());
  const report = reader.read.mock.calls[0][1];
  report({ status: "recognizing text", progress: .3 });
  expect(checks.getSnapshot().pages[0].progress).toBe(.3);
  checks.clear();
  report({ status: "recognizing text", progress: .8 });
  expect(checks.getSnapshot().pages).toEqual([]);
  pending.resolve([word("Friday")]);
  await pending.promise;
  checks.dispose();
});

it.each([new Error("Offline"), "Offline"])("stops on a failed engine load and retries only when requested (%s)", async failure => {
  const { checks, reader } = setup();
  reader.prepare.mockRejectedValueOnce(failure);
  checks.update([page("one", 1)], [photo(1, "one")]);
  await vi.waitFor(() => expect(checks.getSnapshot().error).toContain("Offline"));
  expect(reader.prepare).toHaveBeenCalledTimes(1);
  await checks.prepare();
  await vi.waitFor(() => expect(checks.getSnapshot().pages[0].state).toBe("matches"));
  checks.dispose();
});

it("does not restore readiness when preloading finishes after Finish & clear", async () => {
  const { checks, reader } = setup(), late = deferred();
  reader.prepare.mockReturnValueOnce(late.promise);
  const preparing = checks.prepare();
  await vi.waitFor(() => expect(reader.prepare).toHaveBeenCalled());
  checks.clear(); late.resolve();
  await expect(preparing).rejects.toThrow(/ended/);
  expect(checks.getSnapshot()).toMatchObject({ pages: [], ready: false, preparing: false });
});

it("keeps automatic text preparation separate and waits for PDF resources before declaring offline readiness", async () => {
  const resources = deferred(), prepareOfflineResources = vi.fn(() => resources.promise);
  const { checks, reader } = setup({ prepareOfflineResources });
  await checks.prepare();
  expect(checks.getSnapshot()).toMatchObject({ ready: true, offlineReady: false });
  expect(prepareOfflineResources).not.toHaveBeenCalled();
  const offline = checks.prepareOffline(), same = checks.prepareOffline();
  await vi.waitFor(() => expect(prepareOfflineResources).toHaveBeenCalledOnce());
  expect(checks.getSnapshot()).toMatchObject({ offlineReady: false, offlinePreparing: true });
  expect(reader.read).not.toHaveBeenCalled();
  resources.resolve(); await Promise.all([offline, same]);
  expect(checks.getSnapshot()).toMatchObject({ offlineReady: true, offlinePreparing: false, offlineError: "" });
  expect(reader.prepare).toHaveBeenCalledOnce();
  await checks.prepareOffline(); expect(prepareOfflineResources).toHaveBeenCalledOnce();
  checks.dispose();
});

it("does not claim offline readiness after a resource failure, and permits a deliberate retry", async () => {
  const prepareOfflineResources = vi.fn().mockRejectedValueOnce(new Error("Cache full")).mockResolvedValue();
  const { checks, reader } = setup({ prepareOfflineResources });
  await expect(checks.prepareOffline()).rejects.toThrow("Cache full");
  expect(checks.getSnapshot()).toMatchObject({ ready: true, offlineReady: false, offlinePreparing: false });
  expect(checks.getSnapshot().offlineError).toContain("Cache full");
  await checks.prepareOffline();
  expect(checks.getSnapshot()).toMatchObject({ offlineReady: true, offlineError: "" });
  expect(reader.read).not.toHaveBeenCalled();
  checks.dispose();
});

it.each(["clear", "dispose"])("aborts offline downloads and rejects their late completion after %s", async action => {
  const resources = deferred(), prepareOfflineResources = vi.fn(() => resources.promise);
  const { checks } = setup({ prepareOfflineResources });
  const offline = checks.prepareOffline();
  await vi.waitFor(() => expect(prepareOfflineResources).toHaveBeenCalledOnce());
  checks[action]();
  expect(prepareOfflineResources.mock.calls[0][0].signal.aborted).toBe(true);
  resources.resolve(); await expect(offline).rejects.toThrow("ended");
  expect(checks.getSnapshot()).toMatchObject({ ready: false, offlineReady: false, offlinePreparing: false, offlineError: "" });
});

it("limits legacy navigation artwork to the authenticated first page through the complete check queue", async () => {
  const { checks, reader } = setup();
  const code = { x0: 1019.75, y0: 1389.75, x1: 1073.156, y1: 1443.156, kind: "navigation" };
  reader.read.mockResolvedValue({ codes: [code], words: [word("Friday"),
    { text: "Verify", confidence: 87, bbox: { x0: 993, y0: 1459, x1: 1029, y1: 1475 } },
    { text: "at", confidence: 91, bbox: { x0: 1035, y0: 1460, x1: 1046, y1: 1470 } },
    { text: "qred.org_J", confidence: 0, bbox: { x0: 1048, y0: 1459, x1: 1115, y1: 1475 } },
  ] });
  checks.update([page("one", 1), page("two", 2)], [photo(1, "one"), photo(2, "two")]);
  await vi.waitFor(() => expect(checks.getSnapshot().pages.map(p => p.state)).toEqual(["uncertain", "differences"]));
  expect(checks.getSnapshot().pages[0].comparison.differences).toEqual([]);
  expect(checks.getSnapshot().pages[1].comparison.differences[0].observed).toBe("Verify at qred.org_J");
  checks.dispose();
});

it("uses the newest original photo across watermark and document-bundle aliases", async () => {
  const { checks, open } = setup();
  checks.update([{ ...page("watermark", 1), photo_ids: ["watermark", "bundle-page"] }],
    [photo(1, "watermark", "Friday"), photo(2, "bundle-page", "Monday")]);
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith({ text: "Monday" }));
  expect(checks.getSnapshot().pages[0].captureId).toBe(2);
  checks.dispose();
});

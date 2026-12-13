import { afterEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { attestPagesWithAccount, prepareAccountSignIn } from "./accountSealing.js";
import { encodeBase64Url } from "./sealFormat.js";
import { ACCOUNT_SESSION_SECONDS } from "./accountAuthLimits.js";
import { MAX_FINAL_PDF_BASE_BYTES } from "./finalPdfReceiptFormat.js";

const epoch = Date.parse("2026-12-03T10:00:00Z");
const keyId = "da522162396ab2d0";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const encoded = (length, value = 0) => encodeBase64Url(new Uint8Array(length).fill(value));
const pages = [{ content: "Invented Cedar account document", metadata: { pdf: true, page_number: 1, page_count: 1 } }];
const fields = { pdfDigest: encoded(32, 4), pdfLength: 4096, originalPages: 1, finalPages: 2 };
const identity = { provider: "google", name_source: "google", email: "reader@gmail.com", name: "Cedar Reader", subject: "cedar-reader" };

function fixture() {
  vi.stubGlobal("crypto", webcrypto);
  const state = { now: epoch, finalize: null };
  vi.spyOn(Date, "now").mockImplementation(() => state.now);
  const receipt = { key_id: keyId, timestamp: new Date(epoch).toISOString(), identity, signature: encoded(64, 5) };
  const session = { provider: "google", id: encoded(32, 1), secret: encoded(32, 2),
    commitments: [encoded(32, 3)], startedAt: epoch,
    authorize_url: "https://accounts.google.com/o/oauth2/v2/auth?state=cedar" };
  const requests = [], popup = { close: vi.fn() };
  const fetchImpl = vi.fn(async (path, options) => {
    const body = JSON.parse(options.body);
    requests.push({ path, body, options });
    if (path.endsWith("/status")) return Response.json({ status: "ready", identity, timestamp: receipt.timestamp });
    if (path.endsWith("/finalize") && state.finalize) return state.finalize(body, options);
    if (path.endsWith("/finish")) return Response.json({ finished: true });
    return Response.json(receipt);
  });
  const run = options => attestPagesWithAccount("google", pages, {
    preparedSession: session, popup, fetchImpl, trusted: { [keyId]: publicKey }, ...options,
  });
  return { state, receipt, session, requests, popup, run };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("account final-PDF completion lifetime", () => {
  // Preserve the sign-in tab's previous success lifetime. Only the encrypted
  // session remains open while local rendering and final-file signing finish.
  it("keeps the same session open through rendering/finalization and sends only bounded fingerprints", async () => {
    const flow = fixture();
    const result = { blob: new Blob(["finished receipt-bearing PDF"]) };
    let retainedFinalizer;
    const returned = await flow.run({ complete: async (receipts, { finalizePdf }) => {
      retainedFinalizer = finalizePdf;
      expect(receipts).toEqual([{ ...flow.receipt, public_key: publicKey }]);
      expect(flow.popup.close).toHaveBeenCalledOnce();
      expect(flow.requests.some(request => request.path.endsWith("/finish"))).toBe(false);
      const final = await finalizePdf({ ...fields, pdfBytes: "must never be sent", recordIds: ["untrusted"] });
      expect(final).toEqual({ ...flow.receipt, public_key: publicKey });
      expect(flow.requests.some(request => request.path.endsWith("/finish"))).toBe(false);
      return result;
    } });
    expect(returned).toBe(result);
    expect(flow.requests.map(request => request.path)).toEqual([
      "/api/auth/google/status", "/api/attest/google", "/api/attest/google/finalize", "/api/auth/google/finish",
    ]);
    const finalRequest = flow.requests.find(request => request.path.endsWith("/finalize"));
    expect(finalRequest.body).toEqual({ id: flow.session.id, secret: flow.session.secret,
      commitments: flow.session.commitments, ...fields });
    expect(JSON.stringify(finalRequest.body)).not.toContain(pages[0].content);
    expect(flow.popup.close).toHaveBeenCalledOnce();
    await expect(retainedFinalizer(fields)).rejects.toThrow("completion has ended");
    expect(flow.requests.filter(request => request.path.endsWith("/finalize"))).toHaveLength(1);
  });

  it("preserves attestation-only callers and their immediate cleanup", async () => {
    const flow = fixture();
    await expect(flow.run()).resolves.toEqual([{ ...flow.receipt, public_key: publicKey }]);
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
    expect(flow.requests.some(request => request.path.endsWith("/finalize"))).toBe(false);
  });

  it("cleans up a failed local render without requesting a final signature", async () => {
    const flow = fixture();
    await expect(flow.run({ complete: async () => { throw new Error("Local render failed"); } }))
      .rejects.toThrow("Local render failed");
    expect(flow.requests.map(request => request.path)).toEqual([
      "/api/auth/google/status", "/api/attest/google", "/api/auth/google/finish",
    ]);
    expect(flow.popup.close).toHaveBeenCalledOnce();
  });

  it("propagates final-signing failure and cleans up instead of returning the rendered PDF", async () => {
    const flow = fixture();
    flow.state.finalize = () => Response.json({ error: "Final authorization expired" }, { status: 403 });
    const completed = vi.fn();
    await expect(flow.run({ complete: async (_receipts, { finalizePdf }) => {
      await finalizePdf(fields);
      return completed();
    } })).rejects.toThrow("Final authorization expired");
    expect(completed).not.toHaveBeenCalled();
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });

  it("does not extend the original five-minute deadline while rendering", async () => {
    const flow = fixture();
    await expect(flow.run({ complete: async (_receipts, { finalizePdf }) => {
      flow.state.now = epoch + ACCOUNT_SESSION_SECONDS * 1000;
      return finalizePdf(fields);
    } })).rejects.toThrow("sign-in expired");
    expect(flow.requests.some(request => request.path.endsWith("/finalize"))).toBe(false);
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });

  it("rejects a final-signing response that arrives after that same deadline", async () => {
    const flow = fixture();
    flow.state.finalize = () => {
      flow.state.now = epoch + ACCOUNT_SESSION_SECONDS * 1000;
      return Response.json(flow.receipt);
    };
    await expect(flow.run({ complete: (_receipts, { finalizePdf }) => finalizePdf(fields) }))
      .rejects.toThrow("sign-in expired");
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });

  // Do not use the cancelled request's signal: clearing cookies must still work
  // after a cancellation or failed photo/PDF render.
  it.each(["before finalizing", "during finalizing", "before local completion"])("honors cancellation %s and still clears the session", async phase => {
    const flow = fixture(), controller = new AbortController();
    flow.state.finalize = () => {
      if (phase === "during finalizing") controller.abort();
      return Response.json(flow.receipt);
    };
    await expect(flow.run({ signal: controller.signal, complete: async (_receipts, { finalizePdf }) => {
      if (phase === "before finalizing") controller.abort();
      await finalizePdf(fields);
      if (phase === "before local completion") controller.abort();
      return { blob: new Blob(["late result"]) };
    } })).rejects.toThrow("cancelled");
    expect(flow.requests.some(request => request.path.endsWith("/finalize"))).toBe(phase !== "before finalizing");
    const cleanup = flow.requests.at(-1);
    expect(cleanup.path).toBe("/api/auth/google/finish");
    expect(cleanup.options.keepalive).toBe(true);
    expect(cleanup.options.signal).not.toBe(controller.signal);
    expect(cleanup.options.signal.aborted).toBe(false);
  });

  it.each([
    ["authority", { key_id: "0000000000000000" }],
    ["time", { timestamp: new Date(epoch + 1).toISOString() }],
    ["identity", { identity: { ...identity, email: "different@gmail.com" } }],
  ])("rejects a substituted final-signing %s", async (_name, changes) => {
    const flow = fixture();
    flow.state.finalize = () => Response.json({ ...flow.receipt, ...changes });
    await expect(flow.run({ complete: (_receipts, { finalizePdf }) => finalizePdf(fields) }))
      .rejects.toThrow("Inconsistent final PDF attestation");
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });

  it("rejects a malformed final signature before returning completion", async () => {
    const flow = fixture();
    flow.state.finalize = () => Response.json({ ...flow.receipt, signature: encoded(63) });
    await expect(flow.run({ complete: (_receipts, { finalizePdf }) => finalizePdf(fields) }))
      .rejects.toThrow("Invalid encoded value");
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });

  it.each([
    { originalPages: 2 }, { finalPages: 0 }, { pdfLength: MAX_FINAL_PDF_BASE_BYTES + 1 },
    { pdfDigest: encoded(31) },
  ])("rejects malformed final-file parameters locally: %j", async changes => {
    const flow = fixture();
    await expect(flow.run({ complete: (_receipts, { finalizePdf }) => finalizePdf({ ...fields, ...changes }) }))
      .rejects.toThrow();
    expect(flow.requests.some(request => request.path.endsWith("/finalize"))).toBe(false);
    expect(flow.requests.at(-1).path).toBe("/api/auth/google/finish");
  });
});

it("hashes 100 pages once per preparation while binding each provider to the same ordered commitments", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const digest = vi.spyOn(webcrypto.subtle, "digest");
  const urls = {
    google: "https://accounts.google.com/o/oauth2/v2/auth?state=a",
    microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=b",
    amazon: "https://www.amazon.com/ap/oa?state=c",
  };
  const packet = Array.from({ length: 100 }, (_, i) => ({ content: "Fictional delivery " + i,
    metadata: { pdf: true, page_number: i + 1, page_count: 100, document_root: "c3".repeat(32) } }));
  const fetchImpl = vi.fn(async path => Response.json({ id: path, authorize_url: urls[path.split("/")[3]] }));
  const start = prepareAccountSignIn(packet);
  const sessions = await Promise.all(Object.keys(urls).map(provider => start(provider, { fetchImpl })));
  expect(digest).toHaveBeenCalledTimes(100);
  expect(new Set(sessions.map(session => session.id)).size).toBe(3);
  expect(new Set(sessions[0].commitments).size).toBe(100);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  for (const [, options] of fetchImpl.mock.calls) {
    expect(JSON.parse(options.body)).toEqual({ commitments: sessions[0].commitments });
  }
  packet[25].content = "Revised fictional delivery";
  const next = await prepareAccountSignIn(packet)("google", { fetchImpl });
  expect(digest).toHaveBeenCalledTimes(200);
  expect(next.commitments[25]).not.toBe(sessions[0].commitments[25]);
  expect(next.commitments[24]).toBe(sessions[0].commitments[24]);
});

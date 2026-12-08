import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createAccountAuth } from "./accountAuth.js";
import { cookieSessions, SESSION_SECONDS } from "./accountSession.js";
import { decodeFixedBase64, pageCommitment } from "../src/attestation.js";
import { createQRedSeals } from "../src/qredSealer.js";
import { verifyQRedSeals } from "../src/qredVerifier.js";
import { encodeBase64Url, sha256, utf8 } from "../src/sealFormat.js";
import { finalPdfReceiptHeader, finalPdfReceiptMessage, finalPdfRecordRoot,
  MAX_FINAL_PDF_BASE_BYTES, MAX_FINAL_PDF_PAGES } from "../src/finalPdfReceiptFormat.js";

const origin = "https://qred.test", epoch = Date.parse("2026-12-03T10:00:00Z");
const seed = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes", keyId = "da522162396ab2d0";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q", trusted = { [keyId]: publicKey };
const env = { QRED_ORIGIN: origin, QRED_ATTESTATION_PRIVATE_KEY: seed, QRED_ATTESTATION_KEY_ID: keyId,
  QRED_GOOGLE_CLIENT_ID: "google-client", QRED_GOOGLE_CLIENT_SECRET: "google-secret",
  QRED_MICROSOFT_CLIENT_ID: "microsoft-client",
  QRED_AMAZON_CLIENT_ID: "amazon-client", QRED_AMAZON_CLIENT_SECRET: "amazon-secret" };
const pages = [1, 2].map(number => ({ content: "Cedar reference page " + number,
  metadata: { pdf: true, page_number: number, page_count: 2, document_root: "ca".repeat(32) } }));
const fields = { pdfDigest: encodeBase64Url(new Uint8Array(32).fill(7)), pdfLength: 4096, originalPages: 2, finalPages: 3 };
const identityFor = (provider, account = "cedar") => ({ provider, name_source: provider,
  email: account + "@gmail.com", name: account + " Reader", subject: account + "-account" });

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function fixture(provider = "google", account = "cedar", ready = true) {
  let clock = epoch;
  const jar = new Map(), requests = [];
  const receive = response => {
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";")[0], at = pair.indexOf("=");
      if (header.includes("Max-Age=0")) jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  };
  const cookie = () => [...jar].map(([name, value]) => name + "=" + value).join("; ");
  const handle = request => createAccountAuth({ now: () => clock, trusted })(request, env);
  const post = async (path, body, headers = {}) => {
    requests.push({ path, body });
    return receive(await handle(new Request(origin + path, { method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie(), ...headers },
      body: JSON.stringify(body) })));
  };
  const commitments = await Promise.all(pages.map(async page => encodeBase64Url(await pageCommitment(page.metadata, page.content))));
  const started = await post("/api/auth/" + provider + "/start", { commitments });
  expect(started.status).toBe(200);
  const session = await started.json(), credentials = { id: session.id, secret: session.secret };
  const sessions = cookieSessions(env, origin, () => clock, provider, provider + "-client");
  const pending = await sessions.read(new Request(origin, { headers: { Cookie: cookie() } }), session.id, "request");
  const identity = identityFor(provider, account), timestamp = new Date(epoch).toISOString();
  if (ready) {
    // OAuth identity validation is covered by accountAuth.test.js and the
    // browser protocol tests. This fixture installs the resulting real,
    // encrypted session so finalization can test its authority boundary.
    const header = await sessions.write(session.id, "receipt", { status: "ready", identity,
      issued_at: timestamp, secret_hash: pending.secret_hash, commitments_hash: pending.commitments_hash,
      iat: pending.iat, exp: pending.exp });
    const pair = header.split(";")[0], at = pair.indexOf("=");
    jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const attest = index => post("/api/attest/" + provider, { ...credentials, commitments, index });
  const finalize = (changes = {}, headers) => post("/api/attest/" + provider + "/finalize",
    { ...credentials, commitments, ...fields, ...changes }, headers);
  return { provider, identity, timestamp, credentials, commitments, pending, jar, cookie,
    post, handle, attest, finalize, requests, setTime: value => { clock = value; } };
}

async function signatureMatches(receipt, signatures, changes = {}, digest = fields.pdfDigest) {
  const recordRoot = await finalPdfRecordRoot(signatures.map(signature => decodeFixedBase64(signature, 64)));
  const header = finalPdfReceiptHeader({ mode: 4, keyId, ...fields, recordRoot, ...changes });
  const key = await crypto.subtle.importKey("raw", decodeFixedBase64(publicKey, 32), "Ed25519", false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, decodeFixedBase64(receipt.signature, 64),
    finalPdfReceiptMessage(header, decodeFixedBase64(digest, 32)));
}

describe("account final PDF authority", () => {
  it.each(["google", "microsoft", "amazon"])("derives %s page records and signs only the finished-file context", async provider => {
    const flow = await fixture(provider);
    const receipts = await Promise.all(pages.map(async (_, index) => (await flow.attest(index)).json()));
    for (const [index, receipt] of receipts.entries()) {
      const sealed = await createQRedSeals({ content: pages[index].content,
        pageContext: { pageNumber: index + 1, pageCount: 2, documentRoot: pages[index].metadata.document_root },
        attestation: { ...receipt, public_key: publicKey } });
      await expect(verifyQRedSeals(sealed.seals, "", trusted)).resolves.toMatchObject({ status: "VALID",
        identity_authenticated: true, identity: flow.identity });
    }
    const cookie = flow.cookie();
    const response = await flow.finalize();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(flow.cookie()).toBe(cookie);
    const final = await response.json();
    expect(final).toEqual({ key_id: keyId, timestamp: flow.timestamp, identity: flow.identity, signature: expect.any(String) });
    expect(await signatureMatches(final, receipts.map(receipt => receipt.signature))).toBe(true);
    for (const changes of [{ mode: 3 }, { pdfLength: fields.pdfLength + 1 },
      { originalPages: 1 }, { finalPages: fields.finalPages + 1 }]) {
      expect(await signatureMatches(final, receipts.map(receipt => receipt.signature), changes)).toBe(false);
    }
    expect(await signatureMatches(final, receipts.map(receipt => receipt.signature), {},
      encodeBase64Url(await sha256(utf8.encode("a different finished PDF"))))).toBe(false);
    for (const secret of [seed, ...pages.map(page => page.content), pages[0].metadata.document_root]) {
      expect(JSON.stringify(flow.requests)).not.toContain(secret);
    }
  });

  // Recreate exactly the page signatures issued by this account/session.
  // A caller cannot substitute another account's records even when both
  // accounts use the same authority key and source document commitments.
  it("cannot finalize one account's records using another account with the same authority and source commitments", async () => {
    const alice = await fixture("google", "alice"), bob = await fixture("google", "bob");
    const aliceRecords = await Promise.all(pages.map(async (_, index) => (await alice.attest(index)).json()));
    const bobRecords = await Promise.all(pages.map(async (_, index) => (await bob.attest(index)).json()));
    expect(bob.commitments).toEqual(alice.commitments);
    const final = await (await bob.finalize()).json();
    expect(final.identity).toEqual(bob.identity);
    expect(await signatureMatches(final, bobRecords.map(receipt => receipt.signature))).toBe(true);
    expect(await signatureMatches(final, aliceRecords.map(receipt => receipt.signature))).toBe(false);
    expect((await bob.finalize({ recordIds: aliceRecords.map(receipt => "S-" + receipt.signature) })).status).toBe(400);
    expect((await bob.finalize({ identity: alice.identity })).status).toBe(400);
    expect((await bob.finalize(alice.credentials)).status).toBe(403);
  });

  it("requires the ready session, its browser cookie, secret, provider and same origin", async () => {
    const pending = await fixture("google", "cedar", false);
    expect((await pending.finalize()).status).toBe(403);
    const flow = await fixture();
    expect((await flow.finalize({}, { Cookie: "" })).status).toBe(403);
    expect((await flow.finalize({}, { Origin: "https://other.example" })).status).toBe(403);
    expect((await flow.finalize({ secret: encodeBase64Url(new Uint8Array(32).fill(9)) })).status).toBe(403);
    expect((await flow.post("/api/attest/microsoft/finalize", {
      ...flow.credentials, commitments: flow.commitments, ...fields,
    })).status).toBe(403);
  });

  it("rejects changed or reordered source commitments", async () => {
    const flow = await fixture();
    for (const commitments of [[...flow.commitments].reverse(), flow.commitments.slice(0, 1),
      [flow.commitments[0], encodeBase64Url(new Uint8Array(32).fill(3))]]) {
      expect((await flow.finalize({ commitments })).status).toBe(403);
    }
  });

  it.each([
    { recordRoot: "caller-selected-root" }, { key_id: "0000000000000000" }, { timestamp: "2026-12-04T00:00:00Z" },
    { mode: 3 }, { pdfBytes: "private PDF bytes" }, { originalPages: 1 }, { originalPages: 2.5 },
    { finalPages: 1 }, { finalPages: MAX_FINAL_PDF_PAGES + 1 }, { pdfLength: 31 },
    { pdfLength: MAX_FINAL_PDF_BASE_BYTES + 1 }, { pdfLength: 4096.5 },
    { pdfDigest: "invalid" }, { pdfDigest: fields.pdfDigest + "=" },
  ])("rejects unbound or malformed final-file request fields: %j", async changes => {
    const flow = await fixture();
    expect((await flow.finalize(changes)).status).toBe(400);
  });

  it("retries deterministically without renewing identity, timestamp, cookies or the original deadline", async () => {
    const flow = await fixture();
    const first = await (await flow.finalize()).json();
    const originalCookie = flow.cookie();
    flow.setTime(epoch + 299_000);
    const retry = await flow.finalize();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(first);
    expect(retry.headers.getSetCookie()).toEqual([]);
    expect(flow.cookie()).toBe(originalCookie);
    expect(flow.pending.exp).toBe(epoch / 1000 + SESSION_SECONDS);
    flow.setTime(epoch + SESSION_SECONDS * 1000);
    expect((await flow.finalize()).status).toBe(403);
  });

  // Crypto and other awaited work cannot silently extend the original
  // document-bound five-minute authorization window.
  it("rechecks the same deadline after asynchronous final signing", async () => {
    const flow = await fixture();
    const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
    const sign = vi.spyOn(crypto.subtle, "sign").mockImplementation(async (...args) => {
      const result = await nativeSign(...args);
      const prefix = new TextDecoder().decode(new Uint8Array(args[2]).subarray(0, 32));
      if (prefix.startsWith("QRed final PDF receipt v1")) flow.setTime(epoch + SESSION_SECONDS * 1000);
      return result;
    });
    const response = await flow.finalize();
    expect(sign).toHaveBeenCalled();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("expired") });
  });

  it("stops finalization in the current browser after normal cleanup", async () => {
    const flow = await fixture();
    expect((await flow.finalize()).status).toBe(200);
    expect((await flow.post("/api/auth/google/finish", flow.credentials)).status).toBe(200);
    expect(flow.jar.size).toBe(0);
    expect((await flow.finalize()).status).toBe(403);
  });
});

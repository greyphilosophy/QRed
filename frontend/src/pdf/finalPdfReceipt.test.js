import { createPublicKey, verify as verifyNode } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument, rgb } from "pdf-lib";
import { getPublicKeyAsync, signAsync } from "@noble/ed25519";
import { attestationMessage, decodeFixedBase64, pageCommitment } from "../attestation.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { verifySealCollection } from "../sealCollection.js";
import { bytesToHex, concatenate, decodeBase64Url, encodeBase64Url, sha256, utf8 } from "../sealFormat.js";
import { computeKeyId } from "../sealSignature.js";
import * as sealSignature from "../sealSignature.js";
import { LocalCryptoUnavailable } from "../localCryptoError.js";
import { signatureAlgorithm } from "../signatureProfile.js";
import { referenceRecovery } from "../testSupport/falconReference.js";
import { generateSigningKeyPair } from "../signingKeys.js";
import {
  FINAL_PDF_RECEIPT_LINE_BYTES, FINAL_PDF_RECEIPT_PREFIX, finalPdfReceiptHeader,
  finalPdfReceiptMessage, finalPdfRecordRoot,
} from "../finalPdfReceiptFormat.js";
import { attachFinalPdfReceipt, inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "./finalPdfReceipt.js";
import { renderPdfPage, withPdfDocument } from "./readPdfText.js";

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q";
const timestamp = "2026-11-02T22:28:38.060Z";
const texts = ["Cedar Archive reference 2037", "Approved amount 120.00"];
const identity = { provider: "google", name_source: "google", email: "example@example.test", name: "Example Signer", subject: "public-fixture" };
let base, local, account, keyId, authorities;
const fileBytes = async blob => new Uint8Array(await blob.arrayBuffer());
const ascii = value => utf8.encode(value);
const tailAt = bytes => new TextDecoder("latin1").decode(bytes).lastIndexOf("startxref\n");
const line = bytes => bytes.slice(tailAt(bytes) - FINAL_PDF_RECEIPT_LINE_BYTES, tailAt(bytes));
const insertLine = (bytes, receipt) => concatenate([bytes.slice(0, tailAt(bytes)), receipt, bytes.slice(tailAt(bytes))]);

async function makeRecords(mode, date = timestamp, changedIdentity = identity) {
  const keys = mode === 3 || mode === 4 ? { privateKey, publicKey } : await generateSigningKeyPair(signatureAlgorithm(mode === 10 ? "A" : String(mode)));
  const leaves = await Promise.all(texts.map(async text => bytesToHex(await sha256(utf8.encode(text)))));
  const root = bytesToHex(await sha256(utf8.encode(leaves.join(""))));
  const issued = [], records = [];
  for (const [index, content] of texts.entries()) {
    const context = { pageNumber: index + 1, pageCount: 2, documentRoot: root };
    let attestation;
    if (mode === 4) {
      const metadata = { key_id: keyId, timestamp: date, identity: changedIdentity };
      const commitment = await pageCommitment({ pdf: true, page_number: index + 1, page_count: 2, document_root: root }, content);
      const signature = await signAsync(attestationMessage(metadata, commitment), decodeBase64Url(privateKey));
      attestation = { ...metadata, signature: encodeBase64Url(signature), public_key: publicKey };
      issued.push(signature);
    }
    records.push(await createQRedSeals({ content, ...keys, timestamp: date, pageContext: context, attestation }));
  }
  const pages = await verifySealCollection(records.flatMap(record => record.seals), keys.publicKey,
    (seals, key) => verifyQRedSeals(seals, key, authorities));
  expect(pages.every(page => page.status === "VALID")).toBe(true);
  return { pages, issued, records, keys };
}

function finalizeAccount(fixture = account, metadata = { key_id: keyId, timestamp, identity }) {
  return vi.fn(async request => {
    const header = finalPdfReceiptHeader({ mode: 4, keyId, pdfLength: request.pdfLength,
      originalPages: fixture.issued.length, finalPages: request.finalPages,
      recordRoot: await finalPdfRecordRoot(fixture.issued) });
    const signature = await signAsync(finalPdfReceiptMessage(header, decodeFixedBase64(request.pdfDigest, 32)), decodeBase64Url(privateKey));
    return { ...metadata, signature: encodeBase64Url(signature) };
  });
}

async function verify(bytes, fixture = local, options = {}) {
  return verifyFinalPdfReceipt(inspectFinalPdfReceipt(bytes), { publicKey, authorities, verifiedPages: fixture.pages, ...options });
}

async function rejected(bytes, fixture = local, options = {}) {
  const result = await verify(bytes, fixture, options);
  expect(result.status).not.toBe("matched");
  expect(result.verifiedFile).toBeUndefined();
  expect(await fileBytes(result.fallbackFile)).toEqual(bytes);
  return result;
}

beforeAll(async () => {
  keyId = await computeKeyId(publicKey); authorities = { [keyId]: publicKey };
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(timestamp)); pdf.setModificationDate(new Date(timestamp));
  for (const text of texts) pdf.addPage([300, 300]).drawText(text, { x: 20, y: 240, size: 14 });
  pdf.addPage([300, 300]).drawText("Public backup-sheet placeholder", { x: 20, y: 240, size: 12 });
  base = await pdf.save();
  local = await makeRecords(3); account = await makeRecords(4);
});

describe("final PDF byte receipts", () => {
  it("authenticates local-key output while preserving accepted key-file encodings", async () => {
    const blob = await attachFinalPdfReceipt(base, { privateKey: privateKey + "=", publicKey: publicKey + "=", verifiedPages: local.pages });
    local.bytes = await fileBytes(blob);
    const result = await verify(local.bytes, local, { publicKey: publicKey.replaceAll("-", "+").replaceAll("_", "/") + "=" });
    expect(result).toMatchObject({ status: "matched", mode: 3, keyId, originalPages: 2, finalPages: 3,
      pdfLength: base.length, addedBytes: FINAL_PDF_RECEIPT_LINE_BYTES });
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
  });

  it("checks the ordered document root in restricted sessions before returning a matched file", async ({ onTestFinished }) => {
    const bytes = await fileBytes(await attachFinalPdfReceipt(base, { privateKey, publicKey, verifiedPages: local.pages }));
    const accountBytes = await fileBytes(await attachFinalPdfReceipt(base, {
      publicKey, verifiedPages: account.pages, signFinalPdf: finalizeAccount(),
    }));
    vi.resetModules();
    vi.doMock("../restricted/profile.js", () => ({ restricted: true, verificationOnly: false }));
    vi.doMock("../restricted/module.js", async () => ({ ...await vi.importActual("@noble/ed25519"), sha256 }));
    const pins = {};
    vi.doMock("../trustedAuthorities.json", () => ({ default: pins }));
    onTestFinished(() => {
      vi.doUnmock("../trustedAuthorities.json");
      vi.doUnmock("../restricted/module.js");
      vi.doUnmock("../restricted/profile.js");
      vi.resetModules();
    });
    const strict = await import("./finalPdfReceipt.js");
    const { verifyQRedSeals: verifyPage } = await import("../qredVerifier.js");
    const check = (input, verifiedPages) => strict.verifyFinalPdfReceipt(strict.inspectFinalPdfReceipt(input),
      { publicKey, authorities, verifiedPages });
    // Neither the caller's key nor its authority map can authorize an account in a restricted session.
    await expect(check(accountBytes, account.pages)).resolves.toMatchObject({ status: "untrusted" });
    await expect(verifyPage(account.records[0].seals, publicKey, authorities)).resolves.toMatchObject({
      status: "UNVERIFIED", identity_authenticated: false,
    });
    pins[keyId] = publicKey;
    const pages = await Promise.all(account.records.map(record => verifyPage(record.seals, "", {})));
    for (const page of pages) expect(page).toMatchObject({ status: "VALID", identity_authenticated: true, identity });
    await expect(check(accountBytes, pages)).resolves.toMatchObject({ status: "matched", mode: 4 });
    const edited = accountBytes.slice();
    edited[12] ^= 1;
    await expect(check(edited, pages)).resolves.toMatchObject({ status: "invalid" });
    for (const patch of [{ page_hash: "0".repeat(64) }, { identity_authenticated: false }, { identity: { ...identity, subject: "other" } }]) {
      await expect(check(accountBytes, [pages[0], { ...pages[1], ...patch }])).resolves.toMatchObject({ status: "invalid" });
    }
    for (const length of [0, 30, 31, 33]) {
      await expect(check(accountBytes, pages.map(page => ({ ...page, document_root: "0".repeat(length) })))).resolves.toMatchObject({ status: "invalid" });
    }
    await expect(check(bytes, local.pages)).resolves.toMatchObject({ status: "matched" });
    const changed = local.pages.map(page => ({ ...page, page_hash: "00".repeat(32) }));
    await expect(verify(bytes, { ...local, pages: changed })).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/ordered page hashes/) });
    await expect(check(bytes, changed)).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/ordered page hashes/) });
  });

  it("withholds a valid ML-DSA receipt when the deployment requires a validated provider", async ({ onTestFinished }) => {
    const fixture = await makeRecords(6);
    const options = { ...fixture.keys, verifiedPages: fixture.pages };
    const bytes = await fileBytes(await attachFinalPdfReceipt(base, options));
    vi.stubEnv("VITE_QRED_ML_DSA_POLICY", "validated-only");
    vi.resetModules();
    onTestFinished(() => { vi.unstubAllEnvs(); vi.resetModules(); });
    const strict = await import("./finalPdfReceipt.js");
    const result = await strict.verifyFinalPdfReceipt(strict.inspectFinalPdfReceipt(bytes), options);
    expect(result).toMatchObject({ status: "unsupported", reason: expect.stringContaining("FIPS 140-3") });
    expect(result.verifiedFile).toBeUndefined();
    await expect(strict.attachFinalPdfReceipt(base, options)).rejects.toThrow(/FIPS 140-3/);
  });

  it.each([
    { mode: 6, algorithm: "ML-DSA-65", revision: 2, addedBytes: 4906, receiptBytes: 3366,
      layout: /^(?:%QRED-FINAL-PDF-2 [A-Za-z0-9_-]{204}\n){22}$/u },
    { mode: 7, algorithm: "ML-DSA-44", revision: 3, addedBytes: 3626, receiptBytes: 2477,
      layout: /^(?:%QRED-FINAL-PDF-3 [A-Za-z0-9_-]{204}\n){16}%QRED-FINAL-PDF-3 [A-Za-z0-9_-]{39}\n$/u },
    { mode: 9, algorithm: "FALCON-MRM-512", revision: 5, addedBytes: 1915, receiptBytes: 1308,
      layout: /^(?:%QRED-FINAL-PDF-5 [A-Za-z0-9_-]{204}\n){8}%QRED-FINAL-PDF-5 [A-Za-z0-9_-]{112}\n$/u },
    { mode: 8, algorithm: "FALCON-MRM-1024", revision: 4, addedBytes: 3705, receiptBytes: 2536,
      layout: /^(?:%QRED-FINAL-PDF-4 [A-Za-z0-9_-]{204}\n){16}%QRED-FINAL-PDF-4 [A-Za-z0-9_-]{118}\n$/u },
  ])("authenticates a complete $algorithm PDF and rejects altered files, comment blocks and page signatures", { timeout: 20000 }, async ({
    mode, algorithm, revision, addedBytes, receiptBytes, layout,
  }) => {
    const fixture = await makeRecords(mode), trusted = { publicKey: fixture.keys.publicKey };
    const bytes = await fileBytes(await attachFinalPdfReceipt(base, { ...fixture.keys, verifiedPages: fixture.pages }));
    const result = await verify(bytes, fixture, trusted);
    expect(result).toMatchObject({ status: "matched", mode, originalPages: 2, finalPages: 3, addedBytes });
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
    const raster = data => withPdfDocument(new Blob([data]), async pdf => sha256((await renderPdfPage(pdf, 1, 1)).data));
    expect(await raster(bytes)).toEqual(await raster(base));
    const end = tailAt(bytes), comments = bytes.slice(end - result.addedBytes, end);
    const block = new TextDecoder().decode(comments), prefix = `%QRED-FINAL-PDF-${revision} `;
    expect(block).toMatch(layout);
    const receipt = decodeFixedBase64(block.replaceAll(prefix, "").replaceAll("\n", ""), receiptBytes);
    const pub = trusted.publicKey.split(":")[1];
    const message = concatenate([ascii(`QRed final PDF receipt v${revision}\0`), receipt.slice(0, 57), await sha256(base)]);
    if (mode === 8 || mode === 9) {
      expect(referenceRecovery(decodeBase64Url(pub), receipt.slice(57), message)).toHaveLength(0);
    } else {
      const nodeKey = createPublicKey({ format: "jwk", key: { kty: "AKP", alg: algorithm, pub } });
      expect(verifyNode(null, message, nodeKey, receipt.slice(57))).toBe(true);
    }
    expect((await rejected(bytes, fixture, { publicKey: "" })).status).toBe("untrusted");
    expect((await rejected(bytes, fixture, { publicKey })).status).toBe("untrusted");

    // The page signatures can all be authentic while the PDF bytes or only
    // the final signature have changed. Both cases must leave exact-file mode.
    const edited = bytes.slice(), changedSignature = bytes.slice();
    edited[7] ^= 1;
    changedSignature[end - 3] = bytes[end - 3] === 65 ? 66 : 65;
    for (const changed of [edited, changedSignature]) {
      expect(inspectFinalPdfReceipt(changed).status).toBe("candidate");
      expect((await rejected(changed, fixture, trusted)).status).toBe("invalid");
    }
    const changedPages = fixture.pages.map((page, i) => ({ ...page, record_id: fixture.pages[1 - i].record_id }));
    expect((await rejected(bytes, { pages: changedPages }, trusted)).status).toBe("invalid");
    // Rewrapping can preserve every decoded byte and the file size.
    const rewrapped = ascii(block.replace(/(.)\n(%QRED-FINAL-PDF-[2345] )/u, "\n$2$1"));
    const wrongPrefix = `%QRED-FINAL-PDF-${revision === 2 ? 3 : 2} `;
    for (const malformed of [rewrapped, ascii(block.replace(prefix, wrongPrefix)), ascii(block.replaceAll(prefix, wrongPrefix)),
      comments.slice(223), concatenate([comments, comments]),
      concatenate([comments.slice(0, 223), ascii("% extra\n"), comments.slice(223)])]) {
      expect(inspectFinalPdfReceipt(insertLine(base, malformed)).status).toBe("invalid");
    }
  });

  it("verifies a P-256 receipt with Node, including the final bytes and ordered root", async () => {
    const fixture = await makeRecords(10), trusted = { publicKey: fixture.keys.publicKey };
    const bytes = await fileBytes(await attachFinalPdfReceipt(base, { ...fixture.keys, verifiedPages: fixture.pages }));
    const checked = await verify(bytes, fixture, trusted);
    expect(checked).toMatchObject({ status: "matched", mode: 10, originalPages: 2, finalPages: 3, addedBytes: 181 });
    expect(await fileBytes(checked.verifiedFile)).toEqual(base);
    const block = new TextDecoder().decode(line(bytes));
    expect(block).toMatch(/^%QRED-FINAL-PDF-6 [A-Za-z0-9_-]{162}\n$/u);
    const receipt = decodeFixedBase64(block.trim().split(" ")[1], 121);
    const point = decodeBase64Url(trusted.publicKey.split(":")[1]);
    const nodeKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256",
      x: encodeBase64Url(point.subarray(1, 33)), y: encodeBase64Url(point.subarray(33)) } });
    const message = concatenate([ascii("QRed final PDF receipt v6\0"), receipt.slice(0, 57), await sha256(base)]);
    expect(verifyNode("sha256", message, { key: nodeKey, dsaEncoding: "ieee-p1363" }, receipt.slice(57))).toBe(true);
    const changed = bytes.slice();
    changed[7] ^= 1;
    expect((await rejected(changed, fixture, trusted)).status).toBe("invalid");
    const pages = fixture.pages.map(page => ({ ...page, page_hash: "0".repeat(64) }));
    expect((await rejected(bytes, { pages }, trusted)).status).toBe("invalid");
    expect((await rejected(bytes, fixture, { publicKey: "" })).status).toBe("untrusted");
  });

  it("authenticates account output with a bounded final request and the authority trust map", async () => {
    const signFinalPdf = finalizeAccount();
    account.bytes = await fileBytes(await attachFinalPdfReceipt(base, { publicKey, verifiedPages: account.pages, signFinalPdf }));
    expect(signFinalPdf).toHaveBeenCalledOnce();
    expect(Object.keys(signFinalPdf.mock.calls[0][0]).sort()).toEqual(["finalPages", "originalPages", "pdfDigest", "pdfLength"]);
    expect(signFinalPdf.mock.calls[0][0]).toMatchObject({ originalPages: 2, finalPages: 3, pdfLength: base.length });
    const result = await verify(account.bytes, account, { publicKey: "" });
    expect(result).toMatchObject({ status: "matched", mode: 4, keyId });
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
  });

  it("keeps authority and local-key trust separate and refuses forged candidate objects", async () => {
    expect((await rejected(account.bytes, account, { authorities: {} })).status).toBe("untrusted");
    expect((await rejected(local.bytes, local, { publicKey: "" })).status).toBe("untrusted");
    const other = encodeBase64Url(await getPublicKeyAsync(new Uint8Array(32).fill(43)));
    expect((await rejected(local.bytes, local, { publicKey: other })).status).toBe("untrusted");
    const wronglyVerified = await verifySealCollection(local.records.flatMap(record => record.seals), other);
    expect(wronglyVerified.every(page => page.status === "INVALID")).toBe(true);
    expect((await rejected(local.bytes, { pages: wronglyVerified }, { publicKey: other })).status).toBe("untrusted");
    expect((await rejected(local.bytes, { pages: wronglyVerified }, { publicKey: "malformed" })).status).toBe("untrusted");
    await expect(verifyFinalPdfReceipt({ ...inspectFinalPdfReceipt(local.bytes) }, { publicKey, verifiedPages: local.pages }))
      .rejects.toThrow("Inspect");
  });

  it("requires final account attestation and checks its identity, timestamp, signature and mode", async () => {
    await expect(attachFinalPdfReceipt(base, { publicKey, verifiedPages: account.pages })).rejects.toThrow("requires final PDF attestation");
    for (const change of [{ timestamp: "2026-11-03T22:28:38.060Z" }, { key_id: "0".repeat(16) },
      { identity: { ...identity, email: "other@example.test" } }]) {
      await expect(attachFinalPdfReceipt(base, { publicKey, verifiedPages: account.pages,
        signFinalPdf: finalizeAccount(account, { key_id: keyId, timestamp, identity, ...change }) })).rejects.toThrow("changed");
    }
    const badSignature = finalizeAccount();
    await expect(attachFinalPdfReceipt(base, { publicKey, verifiedPages: account.pages, signFinalPdf: async request => ({
      ...await badSignature(request), signature: encodeBase64Url(new Uint8Array(64)),
    }) })).rejects.toThrow("does not match");
    await rejected(account.bytes, local);
    await rejected(local.bytes, account);
  });

  it("binds every original page, account identity and signing iteration", async () => {
    for (const pages of [[...local.pages].reverse(), local.pages.slice(0, 1), [local.pages[0], local.pages[0]],
      local.pages.map(page => ({ ...page, signature_valid: false }))]) await rejected(local.bytes, { pages });
    await rejected(local.bytes, await makeRecords(3, "2026-11-03T22:28:38.060Z"));
    await rejected(account.bytes, await makeRecords(4, timestamp, { ...identity, subject: "another-account" }));
  });

  // Even unsupported inputs retain their exact immutable upload for the normal
  // PDF/content path. No stripped or repaired file is returned after failure.
  it("separates absent, unsupported and damaged recognizable receipts without changing fallback bytes", async () => {
    expect((await rejected(base)).status).toBe("absent");
    expect((await rejected(concatenate([base, new Uint8Array([10])]))).status).toBe("unsupported");
    expect((await rejected(new Uint8Array())).status).toBe("unsupported");
    const displaced = concatenate([local.bytes.slice(0, tailAt(local.bytes)), ascii("% unsigned comment\n"), local.bytes.slice(tailAt(local.bytes))]);
    expect((await rejected(displaced)).status).toBe("invalid");
    const oversized = insertLine(base, ascii(FINAL_PDF_RECEIPT_PREFIX + "A".repeat(300) + "\n"));
    expect((await rejected(oversized)).status).toBe("invalid");
  });

  // `$` may match before a final LF. Issued files have no bytes after %%EOF.
  it("rejects changed bytes, duplicated/copied receipts and appended data", async () => {
    for (const offset of [7, 20, Math.floor(base.length / 2), tailAt(local.bytes) + 10]) {
      const changed = local.bytes.slice(); changed[offset] ^= 1;
      await rejected(changed);
    }
    const sameLength = base.slice(); sameLength[7] ^= 1;
    await rejected(insertLine(sameLength, line(local.bytes)));
    await rejected(insertLine(local.bytes, line(local.bytes)));
    for (const suffix of [new Uint8Array([10]), new Uint8Array([13]), new Uint8Array([0]), base]) await rejected(concatenate([local.bytes, suffix]));
  });

  it("rejects altered receipt metadata, noncanonical Base64URL and signature encodings", async () => {
    const encoded = new TextDecoder().decode(line(local.bytes)).slice(FINAL_PDF_RECEIPT_PREFIX.length).trimEnd();
    for (const offset of [0, 1, 8, 9, 16, 17, 20, 21, 24, 25, 56, 57, 120]) {
      const receipt = decodeFixedBase64(encoded, 121); receipt[offset] ^= 1;
      await rejected(insertLine(base, ascii(FINAL_PDF_RECEIPT_PREFIX + encodeBase64Url(receipt) + "\n")));
    }
    for (const malformed of [encoded + "=", encoded.slice(1), encoded + "AAAA"]) await rejected(insertLine(base, ascii(FINAL_PDF_RECEIPT_PREFIX + malformed + "\n")));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const noncanonical = encoded.slice(0, -1) + alphabet[alphabet.indexOf(encoded.at(-1)) | 1];
    expect(decodeBase64Url(noncanonical)).toEqual(decodeBase64Url(encoded));
    expect((await rejected(insertLine(base, ascii(FINAL_PDF_RECEIPT_PREFIX + noncanonical + "\n")))).status).toBe("invalid");
  });

  it("does not confuse decoy receipt/trailer strings with a current terminal receipt", async () => {
    const pdf = await PDFDocument.load(base, { updateMetadata: false });
    pdf.setTitle("Decoy\n" + FINAL_PDF_RECEIPT_PREFIX + "AAAA\nstartxref\n42\n%%EOF");
    const stream = pdf.context.register(pdf.context.stream(ascii("% " + FINAL_PDF_RECEIPT_PREFIX + "AAAA\n% startxref\n% 42\n% %%EOF\n")));
    pdf.getPage(0).node.addContentStream(stream);
    const decoy = await pdf.save({ useObjectStreams: false });
    expect(inspectFinalPdfReceipt(decoy).status).toBe("absent");
    const signed = await fileBytes(await attachFinalPdfReceipt(decoy, { privateKey, publicKey, verifiedPages: local.pages }));
    expect((await verify(signed)).status).toBe("matched");
  });

  it("rejects visible edits and added/reordered pages carrying the old receipt", async () => {
    const changed = await PDFDocument.load(base, { updateMetadata: false });
    changed.getPage(0).drawRectangle({ x: 18, y: 234, width: 250, height: 24, color: rgb(1, 1, 1) });
    changed.getPage(0).drawText("Reference 2032", { x: 20, y: 240, size: 14 });
    await rejected(insertLine(await changed.save(), line(local.bytes)));
    changed.addPage([300, 300]);
    await rejected(insertLine(await changed.save(), line(local.bytes)));
    const reordered = await PDFDocument.create();
    for (const page of await reordered.copyPages(await PDFDocument.load(base), [1, 0, 2])) reordered.addPage(page);
    await rejected(insertLine(await reordered.save(), line(local.bytes)));
  });

  it("rejects a valid incremental revision without treating the old receipt as current", async () => {
    // Use an ordinary xref table so the handwritten incremental revision does
    // not depend on a writer's private object-stream numbering conventions.
    const tableBase = await (await PDFDocument.load(base, { updateMetadata: false })).save({ useObjectStreams: false });
    const tableDelivered = await fileBytes(await attachFinalPdfReceipt(tableBase, { privateKey, publicKey, verifiedPages: local.pages }));
    expect((await verify(tableDelivered)).status).toBe("matched");
    const pdf = await PDFDocument.load(tableBase, { updateMetadata: false });
    const page = pdf.getPage(0), pageRef = page.ref;
    const content = ascii("0 0 0 rg\n18 232 260 28 re f\n");
    const contentRef = pdf.context.register(pdf.context.stream(content));
    page.node.addContentStream(contentRef);
    const pageObject = ascii(`${pageRef.objectNumber} ${pageRef.generationNumber} obj\n${page.node.toString()}\nendobj\n`);
    const contentObject = concatenate([
      ascii(`${contentRef.objectNumber} 0 obj\n<< /Length ${content.length} >>\nstream\n`), content, ascii("endstream\nendobj\n"),
    ]);
    const pageOffset = tableDelivered.length + 1, contentOffset = pageOffset + pageObject.length;
    const xrefOffset = contentOffset + contentObject.length;
    const previousXref = /startxref\n([0-9]+)\n%%EOF$/u.exec(new TextDecoder("latin1").decode(tableDelivered))[1];
    const xref = ascii(`xref\n${pageRef.objectNumber} 1\n${String(pageOffset).padStart(10, "0")} 00000 n \n` +
      `${contentRef.objectNumber} 1\n${String(contentOffset).padStart(10, "0")} 00000 n \n` +
      `trailer\n<< /Size ${contentRef.objectNumber + 1} /Root ${pdf.context.trailerInfo.Root.toString()} /Prev ${previousXref} >>\n` +
      `startxref\n${xrefOffset}\n%%EOF`);
    const updated = concatenate([tableDelivered, ascii("\n"), pageObject, contentObject, xref]);
    expect(updated.slice(0, tableDelivered.length)).toEqual(tableDelivered);
    const raster = bytes => withPdfDocument(new Blob([bytes]), async document => sha256((await renderPdfPage(document, 1, 1)).data));
    expect(await raster(updated)).not.toEqual(await raster(tableDelivered));
    expect((await rejected(updated)).status).toBe("absent");
    expect((await rejected(insertLine(updated, line(tableDelivered)))).status).toBe("invalid");
  });

  it("copies upload and record evidence before yielding and returns only an immutable authenticated Blob", async () => {
    const mutable = local.bytes.slice(), candidate = inspectFinalPdfReceipt(mutable);
    mutable.fill(0);
    const pages = local.pages.map(page => ({ ...page }));
    const pending = verifyFinalPdfReceipt(candidate, { publicKey, verifiedPages: pages });
    pages[0].record_id = pages[1].record_id;
    const result = await pending;
    expect(result.status).toBe("matched");
    const exposed = await fileBytes(result.verifiedFile); exposed.fill(0);
    expect(await fileBytes(result.verifiedFile)).toEqual(base);
  });

  it("does not return a stale success after cancellation", async () => {
    const controller = new AbortController();
    const pending = verifyFinalPdfReceipt(inspectFinalPdfReceipt(local.bytes), {
      publicKey, verifiedPages: local.pages, signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(() => inspectFinalPdfReceipt(local.bytes, { signal: controller.signal })).toThrow();
  });

  it("cancels preparation before invoking an external account finalizer", async () => {
    const controller = new AbortController(), signFinalPdf = finalizeAccount();
    const pending = attachFinalPdfReceipt(base, { publicKey, verifiedPages: account.pages, signFinalPdf, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(signFinalPdf).not.toHaveBeenCalled();
  });

  it("captures the account page count and evidence before asynchronous finalization", async () => {
    const supplied = account.pages.map(page => ({ ...page, identity: { ...page.identity } })), signFinalPdf = finalizeAccount();
    const pending = attachFinalPdfReceipt(base, { publicKey, verifiedPages: supplied, signFinalPdf });
    supplied[0].identity.subject = "substituted"; supplied.pop();
    const signed = await fileBytes(await pending);
    expect(signFinalPdf.mock.calls[0][0].originalPages).toBe(2);
    expect((await verify(signed, account)).status).toBe("matched");
  });

  it("keeps actual PDF.js page pixels identical for local and account receipts", async () => {
    async function rasters(bytes) {
      return withPdfDocument(new Blob([bytes]), async pdf => {
        const hashes = [];
        for (let number = 1; number <= pdf.numPages; number++) hashes.push(bytesToHex(await sha256((await renderPdfPage(pdf, number, 1)).data)));
        return hashes;
      });
    }
    const expected = await rasters(base);
    expect(await rasters(local.bytes)).toEqual(expected);
    expect(await rasters(account.bytes)).toEqual(expected);
    expect(await rasters(await fileBytes((await verify(local.bytes)).verifiedFile))).toEqual(expected);
  });
});

it("does not blame the key or PDF when its fingerprint service fails", async () => {
  const bytes = await fileBytes(await attachFinalPdfReceipt(base, { privateKey, publicKey, verifiedPages: local.pages }));
  const keyId = vi.spyOn(sealSignature, "computeKeyId").mockRejectedValueOnce(new LocalCryptoUnavailable("Service unavailable"));
  try {
    expect(await rejected(bytes)).toMatchObject({ status: "unavailable", reason: "Service unavailable" });
  } finally {
    keyId.mockRestore();
  }
});

it("blocks direct account receipt signing in the isolated evaluation", async () => {
  vi.doMock("../localCrypto.js", async importOriginal => ({ ...await importOriginal(), localEvaluation: ["3"] }));
  vi.resetModules();
  try {
    const { attachFinalPdfReceipt: restricted } = await import("./finalPdfReceipt.js");
    const signFinalPdf = finalizeAccount();
    await expect(restricted(base, { publicKey, verifiedPages: account.pages, signFinalPdf }))
      .rejects.toThrow(/Account sealing is unavailable/);
    expect(signFinalPdf).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("../localCrypto.js");
    vi.resetModules();
  }
});

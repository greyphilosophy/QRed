import { expect, it } from "vitest";
import { encodeIdentity } from "./attestation.js";
import { qredPayloadCapacity } from "./qredQr.js";
import { encodeEnvelope, sealEnvelopeOverhead } from "./sealFormat.js";
import { evidenceBodyBudget, MAX_PDF_SEALS, recordCapacity, recordQrCount } from "./sealBudget.js";

it.each([false, true].flatMap(attested => [false, true].map(multiple => [attested, multiple])))( "matches encoded envelope overhead (Attested: %s, multipage: %s)", (attested, multiple) => {
    const identity = { provider: "google", email: "test@example.org", subject: "123", name: "Test signer", name_source: "google" };
    const metadata = { version: attested ? "4" : "3", timestamp: "2026-10-23T12:00:00Z", key_id: "0011223344556677",
      pdf: true, page_number: 1, page_count: multiple ? 2 : 1, document_root: multiple ? "a1".repeat(32) : null,
      identity };
    const body = new Uint8Array([1, 2, 3]);
    const envelope = encodeEnvelope(metadata, new Uint8Array(64), body, "plaintext");
    expect(envelope.length - body.length).toBe(sealEnvelopeOverhead({ attested, multiple, identityBytes: encodeIdentity(identity).length }));
    if (attested) {
      // QRS4 holds the identity directly followed by the signature: unlike
      // its pre-release predecessor, there are no 32 salt bytes per page.
      expect(envelope.length - body.length).toBe(4 + (multiple ? 35 : 15) + encodeIdentity(identity).length + 64);
    }
  });

it("agrees with the QR encoder at the single and multipart capacity boundaries", () => {
  expect(recordCapacity(1)).toBe(qredPayloadCapacity(40));
  expect(MAX_PDF_SEALS).toBe(4);
  for (const count of [1, 2, 3, 4]) {
    expect(recordQrCount(recordCapacity(count))).toBe(count);
    expect(recordQrCount(recordCapacity(count) + 1)).toBe(count + 1);
  }
});

it.each(["3", "6", "7"])("budgets the signed locator before adding optional evidence to v%s", version => {
  const issuerDid = "did:web:issuer.example#one";
  const settings = { version, multiple: true, maxPageSeals: version === "6" ? 2 : 1 };
  const limit = evidenceBodyBudget(100, settings);
  const available = limit - 1 - issuerDid.length;
  expect(evidenceBodyBudget(100, { ...settings, issuerDid })).toBe(available);
  expect(evidenceBodyBudget(available + 1, { ...settings, issuerDid })).toBe(0);
});

it("keeps the losslessly packed ML-DSA-44 signature in one QR up to the encoded evidence limit", () => {
  const settings = { version: "7", maxPageSeals: 1 };
  expect(evidenceBodyBudget(545, settings)).toBe(545);
  expect(evidenceBodyBudget(546, settings)).toBe(0);
  expect(evidenceBodyBudget(546, { ...settings, maxPageSeals: 2 })).toBe(3418);
  expect(evidenceBodyBudget(509, { ...settings, multiple: true })).toBe(509);
  expect(evidenceBodyBudget(510, { ...settings, multiple: true })).toBe(0);
  const raw = { ...settings, compactSignature: false };
  expect(evidenceBodyBudget(512, raw)).toBe(512);
  expect(evidenceBodyBudget(513, raw)).toBe(0);
  expect(evidenceBodyBudget(476, { ...raw, multiple: true })).toBe(476);
  expect(evidenceBodyBudget(477, { ...raw, multiple: true })).toBe(0);
});

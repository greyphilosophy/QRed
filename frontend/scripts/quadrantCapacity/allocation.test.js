import { readFileSync } from "node:fs";
import { signAsync } from "@noble/ed25519";
import { describe, expect, it } from "vitest";
import { createQRedSeals } from "../../src/qredSealer.js";
import { createQRedQrSymbol } from "../../src/qredQr.js";
import { verifyQRedSeals } from "../../src/qredVerifier.js";
import { attestationMessage, pageCommitment } from "../../src/attestation.js";
import { DEFAULT_BOOTSTRAP_URL, decodeBase64Url, encodeBase64Url, qrPayloadBytes,
  sealString, utf8 } from "../../src/sealFormat.js";
import { MIN_WATERMARK_MODULE_SIZE } from "../../src/pdf/watermarkPlacement.js";
import { inspectPageEnvelope, provePageSealAllocation, quadrantAllocationCandidates,
  repackPageSealsUnequally } from "./allocation.mjs";

const reference = JSON.parse(readFileSync(new URL(
  "../../../tests/fixtures/adaptive-watermark/expected.json", import.meta.url), "utf8"));
const boxes = Array.from({ length: 4 }, () => ({ width: 270, height: 360 }));
const firstLengths = [618, 656, 655, 655];
// Public fictional-fixture key, already committed in the adaptive watermark tests.
const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";

describe("experimental quadrant allocation", () => {
  it("crosses the first H boundary only in the failed quadrant and preserves physical size", async () => {
    const [candidate] = await quadrantAllocationCandidates(reference.seals, { failedParts: [0], boxes });
    expect(candidate.partLengths).toEqual(firstLengths);
    expect(candidate.payloadBytes).toEqual([658, 696, 695, 695]);
    expect(candidate.versions).toEqual([28, 29, 29, 29]);
    const actual = candidate.seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }));
    expect(actual.map(symbol => symbol.version)).toEqual(candidate.versions);
    actual.forEach((symbol, index) => {
      expect(symbol.errorCorrectionLevel.bit).toBe(2);
      const size = Math.min(boxes[index].width, boxes[index].height) / symbol.modules.size;
      expect(size).toBe(candidate.moduleSizes[index]);
      expect(size).toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
    });
  });

  it("retains the exact v3 signed envelope, evidence and content without mutating its input", async () => {
    const before = structuredClone(reference), lengths = [...firstLengths];
    const seals = await repackPageSealsUnequally(reference.seals, lengths);
    expect(await provePageSealAllocation(reference.seals, seals)).toMatchObject({
      exactEnvelope: true, envelopeBytes: 2584, transportVersion: "3",
    });
    const original = await verifyQRedSeals(reference.seals, reference.publicKey);
    const recovered = await verifyQRedSeals(seals.toReversed(), reference.publicKey);
    expect(recovered).toMatchObject({ status: "VALID", signature_valid: true,
      content: original.content, record_id: original.record_id, page_hash: original.page_hash,
      timestamp: original.timestamp, key_id: original.key_id, evidence: original.evidence });
    expect(reference).toEqual(before);
    expect(lengths).toEqual(firstLengths);
  });

  it("preserves a valid v4 identity attestation when redistributing two failed quadrants", async () => {
    const content = "Fictional allocation record. ".repeat(75).trim();
    const metadata = { version: "4", pdf: true, page_number: 1, page_count: 1, document_root: null,
      key_id: "da522162396ab2d0", timestamp: "2026-10-20T00:00:00.000Z",
      identity: { provider: "google", email: "demo@example.test", name: "Fictional Operator",
        name_source: "google", subject: "allocation-demo" } };
    const signature = await signAsync(attestationMessage(metadata,
      await pageCommitment(metadata, utf8.encode(content))), decodeBase64Url(privateKey));
    const original = await createQRedSeals({ content, pageContext: { pageNumber: 1, pageCount: 1 },
      encodingStrategy: "plaintext", attestation: { ...metadata, public_key: reference.publicKey,
        signature: encodeBase64Url(signature) } });
    const before = structuredClone(original);
    const candidates = await quadrantAllocationCandidates(original.seals, { failedParts: [0, 2], boxes });
    expect(candidates).toHaveLength(3);
    for (const candidate of candidates) {
      expect(await provePageSealAllocation(original.seals, candidate.seals)).toMatchObject({
        exactEnvelope: true, transportVersion: "4",
      });
      expect(await verifyQRedSeals(candidate.seals.toReversed(), reference.publicKey,
        { [metadata.key_id]: reference.publicKey })).toMatchObject({
        status: "VALID", signature_valid: true, identity_authenticated: true, content,
        identity: metadata.identity,
      });
    }
    expect(original).toEqual(before);
  });

  it("rejects incomplete, corrupted and conflicting source transports before repacking", async () => {
    const { balancedSeals } = await inspectPageEnvelope(reference.seals);
    const damaged = qrPayloadBytes(balancedSeals[0]); damaged[damaged.length - 1] ^= 1;
    await expect(inspectPageEnvelope(balancedSeals.slice(1))).rejects.toThrow("Incomplete");
    await expect(inspectPageEnvelope([sealString(damaged), ...balancedSeals.slice(1)]))
      .rejects.toThrow("digest mismatch");
    await expect(inspectPageEnvelope([...balancedSeals, sealString(damaged)]))
      .rejects.toThrow("Conflicting");
  });

  it("rejects missing, empty, fractional, wrong-total and H-overcapacity part lengths", async () => {
    for (const lengths of [undefined, [646, 646, 1292], [0, 1000, 1000, 584],
      [618.5, 655.5, 655, 655], [618, 656, 655, 654]]) {
      await expect(repackPageSealsUnequally(reference.seals, lengths)).rejects.toThrow("four positive lengths");
    }
    await expect(repackPageSealsUnequally(reference.seals, [2000, 200, 200, 184]))
      .rejects.toThrow("H-level QR capacity");
  });

  it("clamps a full recipient at its physical limit and rejects impossible total capacity", async () => {
    const constrained = boxes.map((box, index) => ({ ...box, width: index === 1 ? 200 : box.width }));
    const [candidate] = await quadrantAllocationCandidates(reference.seals,
      { failedParts: [0], boxes: constrained, versionSteps: [7] });
    expect(candidate.partLengths).toEqual([399, 658, 764, 763]);
    expect(candidate.versions).toEqual([22, 29, 32, 32]);
    expect(candidate.moduleSizes.every(size => size >= MIN_WATERMARK_MODULE_SIZE)).toBe(true);
    expect(await provePageSealAllocation(reference.seals, candidate.seals)).toMatchObject({ exactEnvelope: true });
    expect(await quadrantAllocationCandidates(reference.seals, { failedParts: [0], versionSteps: [7],
      boxes: boxes.map(box => ({ ...box, width: 200 })) })).toEqual([]);
    expect(await quadrantAllocationCandidates(reference.seals, { failedParts: [0],
      boxes: boxes.map(() => ({ width: 40, height: 40 })) })).toEqual([]);
  });

  it("bounds and deduplicates the search and requires a valid failed-part set", async () => {
    const options = { failedParts: [0], boxes, versionSteps: [1, 1, 3, 5, 7], maxCandidates: 2 };
    const candidates = await quadrantAllocationCandidates(reference.seals, options);
    expect(candidates).toHaveLength(2);
    expect(candidates.map(candidate => candidate.versionStep)).toEqual([1, 3]);
    for (const failedParts of [[], [0, 1, 2, 3]]) {
      expect(await quadrantAllocationCandidates(reference.seals, { failedParts, boxes })).toEqual([]);
    }
    for (const invalid of [{ failedParts: [-1] }, { failedParts: [4] }, { boxes: [] },
      { maxCandidates: 9 }, { minVersion: 6 }, { maxVersion: 41 }, { versionSteps: [0] }]) {
      await expect(quadrantAllocationCandidates(reference.seals, { ...options, ...invalid })).rejects.toThrow();
    }
  });

  it("accepts bare compact QRED input and restores the default bootstrap URL", async () => {
    const bare = reference.seals.map(seal => seal.slice(seal.indexOf("#") + 1));
    const seals = await repackPageSealsUnequally(bare, firstLengths);
    expect(seals.every(seal => seal.startsWith(`${DEFAULT_BOOTSTRAP_URL}#QRED3:`))).toBe(true);
    expect(await provePageSealAllocation(reference.seals, seals)).toMatchObject({ exactEnvelope: true });
    expect((await verifyQRedSeals(seals, reference.publicKey)).status).toBe("VALID");
  });
});

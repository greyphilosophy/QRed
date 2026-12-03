import { readFileSync } from "node:fs";
import { signAsync } from "@noble/ed25519";
import { describe, expect, it } from "vitest";
import { createQRedQrSymbol } from "../qredQr.js";
import { createQRedSeals } from "../qredSealer.js";
import { attestationMessage, pageCommitment } from "../attestation.js";
import { encodePageEvidence } from "../pageEvidence.js";
import { inspectPageSealEnvelope, repackPageSeals, repackPageSealsWithLengths } from "../sealRepacking.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { concatenate, decodeBase64Url, decodeTransport, encodeBase64Url,
  qrPayloadBytes, sealString } from "../sealFormat.js";
import { MIN_WATERMARK_MODULE_SIZE } from "./watermarkPlacement.js";
import { watermarkAllocationCandidates } from "./watermarkAllocation.js";

const reference = JSON.parse(readFileSync(new URL(
  "../../../tests/fixtures/adaptive-watermark/expected.json", import.meta.url), "utf8"));
const boxes = Array.from({ length: 4 }, () => ({ width: 270, height: 360 }));
const clear = () => Array.from({ length: 4 }, () => ({ inkCoverage: 0, obstructionRisk: 0 }));
const envelopeOf = seals => {
  const chunks = seals.map(seal => decodeTransport(qrPayloadBytes(seal))).sort((a, b) => a.chunk_number - b.chunk_number);
  return chunks[0].multipart ? concatenate(chunks.map(chunk => chunk.data)) : chunks[0].bytes;
};

describe("bounded content-aware watermark allocation", () => {
  it("uses a smaller H grid only in the failed quadrant while preserving the complete signed record", async () => {
    const before = structuredClone(reference);
    const candidates = await watermarkAllocationCandidates(reference.seals, { failedParts: [0], boxes });
    expect(candidates).toHaveLength(2);
    const [candidate] = candidates;
    expect(candidate).toMatchObject({ partLengths: [618, 656, 655, 655],
      payloadBytes: [658, 696, 695, 695], versions: [28, 29, 29, 29], errorCorrectionLevel: "H" });
    for (const proposal of candidates) {
      const symbols = proposal.seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }));
      expect(symbols.map(symbol => symbol.version)).toEqual(proposal.versions);
      symbols.forEach((symbol, index) => {
        expect(symbol.errorCorrectionLevel.bit).toBe(2);
        const size = Math.min(boxes[index].width, boxes[index].height) / symbol.modules.size;
        expect(size).toBe(proposal.moduleSizes[index]);
        expect(size).toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
      });
      expect(envelopeOf(proposal.seals)).toEqual(envelopeOf(reference.seals));
      const recovered = await verifyQRedSeals(proposal.seals.toReversed(), reference.publicKey);
      const original = await verifyQRedSeals(reference.seals, reference.publicKey);
      expect(recovered).toMatchObject({ status: "VALID", signature_valid: true, content: original.content,
        record_id: original.record_id, page_hash: original.page_hash, evidence: original.evidence });
    }
    expect(reference).toEqual(before);
  });

  it("uses original-page measurements to favor clearer recipients without enlarging their existing grids", async () => {
    const obstruction = clear();
    obstruction[1] = { inkCoverage: .4, obstructionRisk: .3 };
    const before = structuredClone(obstruction);
    const [guided] = await watermarkAllocationCandidates(reference.seals, { failedParts: [0], boxes, obstruction });
    const [neutral] = await watermarkAllocationCandidates(reference.seals, { failedParts: [0], boxes, obstruction: clear() });
    expect(guided.partLengths[1]).toBeLessThan(neutral.partLengths[1]);
    expect(guided.partLengths[2]).toBeGreaterThan(neutral.partLengths[2]);
    expect(guided.partLengths[3]).toBeGreaterThan(neutral.partLengths[3]);
    expect(guided.versions).toEqual([28, 29, 29, 29]);
    expect(guided.partLengths.reduce((sum, length) => sum + length, 0)).toBe(2584);
    expect(envelopeOf(guided.seals)).toEqual(envelopeOf(reference.seals));
    expect(obstruction).toEqual(before);
    // Narrow text can have zero broad-graphic risk; its ink still affects ranking.
    obstruction[1] = { inkCoverage: .8, obstructionRisk: 0 };
    const [inkOnly] = await watermarkAllocationCandidates(reference.seals, { failedParts: [0], boxes, obstruction });
    expect(inkOnly.partLengths[1]).toBeLessThan(neutral.partLengths[1]);
  });

  it("preserves an authenticated v4 record and evidence while redistributing two failed quadrants", async () => {
    const content = "Fictional allocation record 2047. ".repeat(70).trim();
    const pageEvidence = encodePageEvidence({ text: content, width: 612, height: 792,
      layout: { mode: 3, lines: [{ x: .1, y: .1, width: .7, height: .03 }] },
      ocrReadings: [{ line: 0, observed: "Fictional allocation record 2O47." }] });
    const metadata = { version: "4", pdf: true, page_evidence: true,
      page_number: 1, page_count: 1, document_root: null,
      key_id: "da522162396ab2d0", timestamp: "2026-10-20T00:00:00.000Z",
      identity: { provider: "google", email: "demo@example.test", name: "Fictional Operator",
        name_source: "google", subject: "allocation-demo" } };
    // Public fictional-fixture key, already used by the existing attestation tests.
    const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes";
    const signature = await signAsync(attestationMessage(metadata,
      await pageCommitment(metadata, pageEvidence)), decodeBase64Url(privateKey));
    const original = await createQRedSeals({ content, pageEvidence, encodingStrategy: "plaintext",
      pageContext: { pageNumber: 1, pageCount: 1 },
      attestation: { ...metadata, public_key: reference.publicKey, signature: encodeBase64Url(signature) } });
    const before = structuredClone(original), trust = { [metadata.key_id]: reference.publicKey };
    const verified = await verifyQRedSeals(original.seals, reference.publicKey, trust);
    expect(verified).toMatchObject({ status: "VALID", identity_authenticated: true });
    const balanced = await repackPageSeals(original.seals);
    const baselineVersions = balanced.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }).version);
    const candidates = await watermarkAllocationCandidates(balanced, { failedParts: [0, 2], boxes });
    expect(candidates).toHaveLength(2);
    for (const candidate of candidates) {
      expect(candidate.payloadBytes).toEqual(candidate.partLengths.map(length => length + 24));
      expect(envelopeOf(candidate.seals)).toEqual(envelopeOf(original.seals));
      const symbols = candidate.seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }));
      expect(symbols.map(symbol => symbol.version)).toEqual(candidate.versions);
      symbols.forEach((symbol, index) => {
        expect(symbol.errorCorrectionLevel.bit).toBe(2);
        const size = Math.min(boxes[index].width, boxes[index].height) / symbol.modules.size;
        expect(size).toBe(candidate.moduleSizes[index]);
        expect(size).toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
      });
      for (const index of [0, 2]) expect(candidate.versions[index]).toBeLessThan(baselineVersions[index]);
      const recovered = await verifyQRedSeals(candidate.seals.toReversed(), reference.publicKey, trust);
      expect(recovered).toMatchObject({ status: "VALID", signature_valid: true,
        metadata_authenticated: true, identity_authenticated: true, identity: metadata.identity,
        content, record_id: verified.record_id, page_hash: verified.page_hash, evidence: verified.evidence });
    }
    expect(original).toEqual(before);
  });

  it("preserves actual four-part baseline lengths and shrinks only observed failed quadrants", async () => {
    const seals = await repackPageSealsWithLengths(reference.seals, [618, 656, 655, 655]);
    const [candidate] = await watermarkAllocationCandidates(seals, { failedParts: [0], boxes });
    expect(candidate.partLengths[0]).toBeLessThan(618);
    expect(candidate.versions[0]).toBe(27);
    expect(candidate.partLengths.slice(1).every((length, i) => length >= [656, 655, 655][i])).toBe(true);
    expect(envelopeOf(candidate.seals)).toEqual(envelopeOf(seals));
    const obstruction = clear().map(() => ({ inkCoverage: 1, obstructionRisk: 1 }));
    expect(await watermarkAllocationCandidates(seals, { failedParts: [], boxes, obstruction })).toEqual([]);
  });

  it("uses current-version space before growing other grids and respects physical capacity limits", async () => {
    const constrained = boxes.map((box, index) => ({ ...box, width: index === 1 ? 200 : box.width }));
    const [candidate] = await watermarkAllocationCandidates(reference.seals,
      { failedParts: [0], boxes: constrained, versionSteps: [7] });
    expect(candidate.partLengths).toEqual([399, 658, 764, 763]);
    expect(candidate.versions).toEqual([22, 29, 32, 32]);
    expect(candidate.moduleSizes.every(size => size >= MIN_WATERMARK_MODULE_SIZE)).toBe(true);
    expect(await watermarkAllocationCandidates(reference.seals, { failedParts: [0], versionSteps: [7],
      boxes: boxes.map(box => ({ ...box, width: 200 })) })).toEqual([]);
    expect(await watermarkAllocationCandidates(reference.seals, { failedParts: [0],
      boxes: boxes.map(() => ({ width: 40, height: 40 })) })).toEqual([]);
  });

  it("allows a small existing recipient to grow to its full physical capacity", async () => {
    const seals = await repackPageSealsWithLengths(reference.seals, [1233, 1233, 1, 117]);
    const before = seals.slice();
    expect(seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }).version))
      .toEqual([40, 40, 5, 13]);
    const constrained = boxes.map((box, index) => ({ ...box, width: index === 3 ? 103.5 : 270 }));
    // A custom large reduction leaves the version-5 recipient as the only
    // place with enough room. Reaching version 40 takes more than 33 steps.
    const candidates = await watermarkAllocationCandidates(seals, {
      failedParts: [0], boxes: constrained, versionSteps: [33],
    });
    expect(candidates).toHaveLength(1);
    const [candidate] = candidates;
    const symbols = candidate.seals.map(seal => createQRedQrSymbol(seal, { errorCorrectionLevel: "H" }));
    expect(symbols.map(symbol => symbol.version)).toEqual([7, 40, 40, 13]);
    symbols.forEach((symbol, index) => {
      expect(Math.min(constrained[index].width, constrained[index].height) / symbol.modules.size)
        .toBeGreaterThanOrEqual(MIN_WATERMARK_MODULE_SIZE);
    });
    expect(envelopeOf(candidate.seals)).toEqual(envelopeOf(reference.seals));
    const original = await verifyQRedSeals(reference.seals, reference.publicKey);
    expect(await verifyQRedSeals(candidate.seals, reference.publicKey)).toMatchObject({
      status: "VALID", signature_valid: true, content: original.content,
      record_id: original.record_id, page_hash: original.page_hash,
      timestamp: original.timestamp, evidence: original.evidence,
    });
    expect(seals).toEqual(before);
  });

  it("rejects incomplete and damaged source carriers before producing a candidate", async () => {
    const four = await repackPageSeals(reference.seals);
    const damaged = qrPayloadBytes(four[0]); damaged[damaged.length - 1] ^= 1;
    const options = { failedParts: [0], boxes };
    await expect(watermarkAllocationCandidates(four.slice(1), options)).rejects.toThrow("Incomplete");
    await expect(watermarkAllocationCandidates([sealString(damaged), ...four.slice(1)], options))
      .rejects.toThrow("digest mismatch");
    await expect(watermarkAllocationCandidates([...four, sealString(damaged)], options)).rejects.toThrow("Conflicting");
  });

  it("limits the candidate count, deduplicates steps, and validates bounded inputs", async () => {
    const options = { failedParts: [0, 0], boxes, versionSteps: [1, 1, 2, 3] };
    const candidates = await watermarkAllocationCandidates(reference.seals, options);
    expect(candidates.map(candidate => candidate.versionStep)).toEqual([1, 2]);
    expect(await watermarkAllocationCandidates(reference.seals, { ...options, maxCandidates: 1 })).toHaveLength(1);
    expect(await watermarkAllocationCandidates(reference.seals, { ...options, failedParts: [0, 1, 2, 3] })).toEqual([]);
    for (const invalid of [{ failedParts: [-1] }, { failedParts: [4] }, { boxes: [] },
      { maxCandidates: 3 }, { versionSteps: [0] }, { versionSteps: [34] },
      { obstruction: [] }, { obstruction: clear().map(() => ({ inkCoverage: NaN, obstructionRisk: 0 })) }]) {
      await expect(watermarkAllocationCandidates(reference.seals, { ...options, ...invalid })).rejects.toThrow();
    }
  });

  it("keeps the repacker envelope metadata independent of caller changes", async () => {
    const info = await inspectPageSealEnvelope(reference.seals);
    expect(info.envelopeBytes).toBe(2584);
    const lengths = [618, 656, 655, 655];
    const seals = info.repack(lengths);
    lengths[0] = 1;
    expect(envelopeOf(seals)).toEqual(envelopeOf(reference.seals));
  });
});

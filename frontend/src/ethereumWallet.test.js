import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { connectWallet, withWalletSigner } from "./ethereumWallet.js";
import { parseWalletSignature, verifyWalletSignature, walletDigest, walletTypedData } from "./walletSignature.js";
import { addressBytes, walletHeaderSize } from "./walletRecord.js";
import { createSignedRecord } from "./qredSealer.js";
import { decodeSeal, verifyQRedSeals } from "./qredVerifier.js";
import { verifySealCollection, sealCollectionProgress } from "./sealCollection.js";
import { documentRootFromHashes } from "./documentRoot.js";
import { createDocumentBundle } from "./documentBundle.js";
import { evidenceBodyBudget } from "./sealBudget.js";
import { bytesToHex, encodeEnvelope, sealString, utf8 } from "./sealFormat.js";
import { attachFinalPdfReceipt, inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "./pdf/finalPdfReceipt.js";

const address = "0x17c5185167401ed00cf5f5b2fc97d9bbfdb7d025";
const timestamp = "2026-12-17T00:00:00.000Z";
const page = { wallet_address: address, chain_id: 1, timestamp, page_count: 3, document_root: "ab".repeat(32) };
const receipt = { finalPages: 4, pdfLength: 12345, digest: new Uint8Array(32).fill(1), recordRoot: new Uint8Array(32).fill(2) };

// Independent vectors from ethers TypedDataEncoder.hash and @metamask/eth-sig-util V4.
it.each([
  [undefined, "cadc73b1103a86511729aa9ce4036534d39c556621a3b5db9960399fa8688212",
    "0x6c2524cf0719dff289a9386f13f0fb2e5d742231141c4b663b77dbb22a59b48b0b41371a15e666b2d43e482c93468d64d9470d844ab9d1da383f7080d96672221b"],
  [receipt, "49b5f285a00bee676943a0ccf261785e058c65f47155c0755d7ef875ab5d406b",
    "0x61067f923e5049ffb9d9b2b735ed3bdde2eb8216c4769ad4f5b0218e085395780731cab0257e81ccc5e1235a26b7fd05b2c8e125a5355eb9f82f0b8f173efe6e1c"],
])("matches the independent wallet digest and signature %#", (file, digest, hex) => {
  expect(bytesToHex(walletDigest(walletTypedData(page, file)))).toBe(digest);
  const sig = parseWalletSignature(hex);
  expect(verifyWalletSignature(sig, page, file)).toBe(true);
  expect(verifyWalletSignature(sig, page, file ? undefined : receipt)).toBe(false);
  for (const changed of [{ chain_id: 2 }, { wallet_address: "0x" + "aa".repeat(20) },
    { timestamp: "2026-12-16T00:00:00.000Z" }, { page_count: 4 }, { document_root: "00".repeat(32) }]) {
    expect(verifyWalletSignature(sig, { ...page, ...changed }, file)).toBe(false);
  }
  if (file) for (const changed of [{ finalPages: 5 }, { pdfLength: 12346 },
    { digest: new Uint8Array(32) }, { recordRoot: new Uint8Array(32) }]) {
    expect(verifyWalletSignature(sig, page, { ...file, ...changed })).toBe(false);
  }
  const { r, s } = secp256k1.Signature.fromBytes(sig.subarray(0, 64));
  const high = new secp256k1.Signature(r, secp256k1.Point.Fn.ORDER - s);
  const alternate = Uint8Array.of(...high.toBytes(), sig[64] ^ 1);
  expect(verifyWalletSignature(alternate, page, file)).toBe(false);
  sig[64] = 2;
  expect(verifyWalletSignature(sig, page, file)).toBe(false);
});

function fixture() {
  const messages = [], listeners = new Map();
  const provider = {
    on: (event, fn) => listeners.set(event, fn),
    removeListener: event => listeners.delete(event),
    async request({ method, params }) {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [address];
      if (method === "eth_chainId") return "0x1";
      if (method !== "eth_signTypedData_v4" || params[0] !== address) throw new Error();
      const data = JSON.parse(params[1]);
      messages.push(data);
      const sig = secp256k1.sign(walletDigest(data), new Uint8Array(32).fill(0x42), { prehash: false, format: "recovered" });
      return "0x" + bytesToHex(Uint8Array.of(...sig.slice(1), sig[0]));
    },
  };
  const controller = new AbortController();
  const sign = async run => withWalletSigner(await connectWallet(provider, controller.signal), { signal: controller.signal }, run);
  return { sign, messages, provider, listeners, controller };
}

async function records(signer, texts) {
  const doc = await signer.signDocument(texts.map(text => ({ body: utf8.encode(text) })), timestamp);
  return Promise.all(texts.map((content, index) => createSignedRecord({ content, timestamp, encodingStrategy: "plaintext",
    pageContext: { pageCount: texts.length, pageNumber: index + 1, documentRoot: doc.root,
      proof: doc.proof(index), signature: doc.signature } }, signer)));
}

describe("one Ethereum document approval and one file approval", () => {
  it("verifies an odd tree in any order, preserves duplicate text and verifies the receipt offline", async () => {
    const { sign, messages, listeners } = fixture();
    const pdf = await PDFDocument.create();
    const texts = ["First page", "First page", "Third page"];
    for (const text of texts) pdf.addPage().drawText(text);
    const input = await pdf.save();
    const { issued, bytes } = await sign(async signer => {
      const issued = await records(signer, texts);
      const seals = issued.flatMap(item => item.seals).reverse();
      const verifiedPages = await verifySealCollection(seals);
      expect(verifiedPages.map(item => item.content)).toEqual(texts);
      expect(new Set(verifiedPages.map(item => item.record_id)).size).toBe(3);
      expect(verifiedPages.every(item => item.status === "VALID" && item.wallet_address === address && !item.identity_authenticated)).toBe(true);
      expect(await documentRootFromHashes(verifiedPages.map(p => p.page_hash))).toBe(issued[0].document_root);
      expect(sealCollectionProgress(seals.slice(1), verifiedPages.slice(1)).complete).toBe(false);
      expect(sealCollectionProgress(seals, verifiedPages).complete).toBe(true);
      const sealed = await attachFinalPdfReceipt(input, { signer, verifiedPages });
      return { issued, bytes: new Uint8Array(await sealed.arrayBuffer()) };
    });
    expect(messages.map(item => item.primaryType)).toEqual(["QRedDocument", "QRedFinalPDF"]);
    expect(listeners.size).toBe(0);
    const bundle = await createDocumentBundle(issued);
    const pages = await verifySealCollection(bundle.seals);
    expect(pages).toHaveLength(3);
    const verify = (data, verifiedPages = pages) => verifyFinalPdfReceipt(inspectFinalPdfReceipt(data), { verifiedPages });
    expect(await verify(bytes)).toMatchObject({ status: "matched", mode: 11, addedBytes: 182 });
    const altered = bytes.slice();
    altered[7] ^= 1;
    for (const result of [await verify(altered), await verify(bytes, pages.slice(1)), await verify(bytes, [...pages].reverse()),
      await verify(bytes, pages.map((p, i) => i === 2 ? { ...p, chain_id: 2 } : p))]) {
      expect(result.status).not.toBe("matched");
      expect(result.verifiedFile).toBeUndefined();
    }
    const seal = decodeSeal(issued[2].seals[0]);
    for (const patch of [{ page_number: 2 }, { page_count: 4 }, { key_id: "ab".repeat(8) },
      { chain_id: 137 }, { wallet_address: "0x" + "ab".repeat(20) },
      { wallet_proof: ["ab".repeat(32), seal.wallet_proof[1]] }, { document_root: "ab".repeat(32) }]) {
      const packet = encodeEnvelope({ ...seal, ...patch }, seal.signature, seal.data, "plaintext");
      const result = await verifyQRedSeals([sealString(packet)]);
      expect(result.status).toBe("INVALID");
      expect(result.wallet_address).toBeUndefined();
    }
    for (const offset of [11, 57, 85, 146, 160, seal.bytes.length - 1]) {
      const packet = seal.bytes.slice();
      packet[offset] ^= 1;
      expect((await verifyQRedSeals([sealString(packet)])).status).not.toBe("VALID");
    }
  });

  it("budgets exactly the proof and metadata and fails closed on partial scans", async () => {
    const budget = evidenceBodyBudget(1, { version: "B" });
    expect(budget).toBe(2839);
    expect(evidenceBodyBudget(1, { version: "B", multiple: true, pageCount: 3 })).toBe(2739);
    expect(walletHeaderSize(65535)).toBe(28 + 16 * 32);
    expect(() => walletHeaderSize(65536)).toThrow();
    for (const n of [budget, budget + 1]) {
      const { sign, messages } = fixture();
      const [{ seals }] = await sign(signer => records(signer, ["x".repeat(n)]));
      expect(seals.length).toBe(n === budget ? 1 : 2);
      if (seals.length > 1) expect((await verifyQRedSeals(seals.slice(1))).status).toBe("INCOMPLETE");
      expect(await verifyQRedSeals(seals)).toMatchObject({ status: "VALID", content: "x".repeat(n) });
      expect(messages).toHaveLength(1);
    }
  });
});

describe("wallet boundaries", () => {
  it.each(["chainChanged", "accountsChanged", "disconnect", "cancel"])("abandons a pending approval on %s", async event => {
    const { provider, controller, sign, listeners, messages } = fixture();
    const original = provider.request;
    provider.request = async input => {
      if (input.method !== "eth_signTypedData_v4") return original(input);
      if (event === "cancel") controller.abort();
      else listeners.get(event)();
      return new Promise(() => {});
    };
    await expect(sign(signer => records(signer, ["One page"]))).rejects.toThrow(/changed|abort/i);
    expect(messages).toHaveLength(0);
    expect(listeners.size).toBe(0);
  });

  it.each(["account", "network", "signature", "rejected", "unsupported", "malformed"])("stops on %s without a downgrade", async problem => {
    const { provider, sign, messages } = fixture();
    const original = provider.request;
    provider.request = async input => {
      const response = await original(input);
      if (!messages.length) return response;
      if (input.method === "eth_accounts" && problem === "account") return ["0x" + "ab".repeat(20)];
      if (input.method === "eth_chainId" && problem === "network") return "0xa";
      if (input.method === "eth_signTypedData_v4") {
        if (problem === "signature") return "0x" + "11".repeat(64) + "1b";
        if (problem === "malformed") return "0x23";
        if (problem === "rejected") throw Object.assign(new Error("sensitive error"), { code: 4001 });
        if (problem === "unsupported") throw new Error("sensitive error");
      }
      return response;
    };
    await expect(sign(signer => records(signer, ["Example"]))).rejects.toThrow(/changed|match|65-byte|declined|EIP-712/);
    expect(messages).toHaveLength(1);
  });

  it("rejects malformed account and network responses", async () => {
    const { controller } = fixture();
    expect(() => addressBytes("0x" + "00".repeat(20))).toThrow();
    for (const value of [null, "0x1234", [], ["0x0"], ["0x" + "g".repeat(40)]]) {
      await expect(connectWallet({ request: async () => value }, controller.signal)).rejects.toThrow();
    }
    for (const value of ["0x0", "0x20000000000000", 1, "eth"]) {
      const request = async ({ method }) => method === "eth_requestAccounts" ? [address] : value;
      await expect(connectWallet({ request }, controller.signal)).rejects.toThrow(/network/);
    }
  });

  it("blocks wallet RPCs and verification in a validated-provider build", async () => {
    const { sign, controller } = fixture();
    const [record] = await sign(signer => records(signer, ["Fictional invoice"]));
    vi.stubEnv("VITE_QRED_ML_DSA_POLICY", "validated-only");
    vi.resetModules();
    try {
      const guarded = await import("./ethereumWallet.js");
      const verifier = await import("./qredVerifier.js");
      const request = vi.fn();
      await expect(guarded.connectWallet({ request }, controller.signal)).rejects.toThrow(/unavailable/);
      expect(request).not.toHaveBeenCalled();
      expect((await verifier.verifyQRedSeals(record.seals)).status).toBe("ERROR");
    } finally { vi.unstubAllEnvs(); vi.resetModules(); }
  });
});

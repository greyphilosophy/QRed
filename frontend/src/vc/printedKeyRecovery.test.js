import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startKeyCheck } from "./printedKeyRecovery.js";
import { recoveredKeys } from "./barcodeKeys.js";
import { verifyLicenseCredential } from "./verifyLicense.js";
import { barcode, pack85 } from "./testSupport/printedLicense.js";

function source() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const compressed = Buffer.concat([Buffer.of(2 + (Buffer.from(y, "base64url")[31] & 1)), Buffer.from(x, "base64url")]);
  const digest = createHash("sha256").update(compressed).digest("hex");
  function card(id, { iin = "999999", field = "ZXB", size = 88, extra = "", data = "" } = {}) {
    const blank = "0".repeat(size);
    const input = barcode(iin, ["DLDAQ" + id + "\nDCSFIXTURE" + data + "\r", field.slice(0, 2) + field + blank + extra + "\r"], "10");
    for (let i = 0; i < 128; i++) {
      const value = pack85(sign("sha256", Buffer.from(input), privateKey));
      if (value.length === size) return input.replace(blank, () => value);
    }
    throw Error("No signature of requested size");
  }
  return { card, point: compressed.toString("hex"), digest };
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected request"); })));
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("checks one candidate against a third signature and reveals only public information", async () => {
  const { card, point, digest } = source();
  const read = startKeyCheck(digest.match(/../g).join(":").toUpperCase());
  expect(await read(card("FIRST"))).toEqual({ count: 1 });
  expect(await read(card("SECOND", { size: 89 }))).toEqual({ count: 2 });
  expect(await read(card("THIRD", { size: 90 }))).toEqual({
    count: 3, iin: "999999", field: "ZXB", point, digest, compared: true, known: false,
  });
  await expect(read(card("FOURTH"))).rejects.toThrow();
});

it("never installs a key, even for a consistent group claiming an existing issuer", async () => {
  const { card } = source();
  const options = { iin: "636001", field: "ZNB" };
  const current = JSON.stringify(recoveredKeys);
  const read = startKeyCheck();
  const test = card("A", options);
  await read(test);
  await read(card("B", options));
  expect(await read(card("C", options))).toMatchObject({ known: false, compared: false });
  expect(JSON.stringify(recoveredKeys)).toBe(current);
  expect(await verifyLicenseCredential(test, null)).toEqual({ proofValid: false, recoveredMismatch: true });
});

it("withholds the candidate on a fingerprint mismatch and rejects malformed reference values", async () => {
  const { card } = source();
  for (const bad of [" ", "1", "zz".repeat(32), "a".repeat(63)]) expect(() => startKeyCheck(bad)).toThrow();
  const read = startKeyCheck("ff".repeat(32));
  await read(card("A"));
  await read(card("B"));
  expect(await read(card("C"))).toEqual({ mismatch: true });
});

it("rejects duplicate cards, issuer or field changes, and mixed keys even on the last card", async () => {
  const { card } = source();
  const first = card("A");
  for (const bad of [first, card(" a ", { size: 89 }), card("C", { iin: "999998" }),
    card("C", { field: "ZXC" }), card("C").replace("FIXTURE", "CHANGED"), source().card("C")]) {
    for (const holdout of [true, false]) {
      const read = startKeyCheck();
      await read(first);
      if (holdout) await read(card("B"));
      await expect(read(bad)).rejects.toThrow();
      await expect(read(card("D"))).rejects.toThrow();
    }
  }
});

it("requires independent Web Crypto verification on the holdout", async () => {
  const { card } = source();
  const read = startKeyCheck();
  await read(card("A"));
  await read(card("B"));
  const check = vi.spyOn(crypto.subtle, "verify").mockResolvedValue(false);
  await expect(read(card("C"))).rejects.toThrow();
  expect(check).toHaveBeenCalledTimes(1);
});

it("rejects ambiguous formats, unsigned samples, wrong known elements and other signature profiles", async () => {
  const { card } = source();
  for (const bad of ["garbage", barcode("999999", ["DLDAQTEST\r"]), card(""), card("C", { iin: "636014" }),
    card("C", { iin: "636000" }), card("D", { field: "ZZA" }), card("E", { field: "ZCE" }),
    card("F", { extra: "\nZXA" + "0".repeat(88) }), card("G", { data: "\nSIG" + "0".repeat(80) }),
    card("H", { data: "\nSCVDAQ;DCS" }), card("I", { data: "\nDAQREPEATED" })]) {
    await expect(startKeyCheck()(bad)).rejects.toThrow();
  }
});

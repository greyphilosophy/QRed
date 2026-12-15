import { expect, it, vi } from "vitest";
import { checkResponse, serviceQueue } from "./services.js";
import { LocalCryptoUnavailable } from "../../src/localCryptoError.js";

const flags = { enabled: true, enforced: true, version: "v1.0.1" };
const sign = { ...flags, op: "sign", approved: ["derive", "sign", "verify"], bytes: new Uint8Array(64) };

// A working signature alone cannot establish that each service was approved.
it.each([
  { approved: undefined }, { approved: [] }, { approved: ["sign", "verify"] },
  { approved: ["derive", "verify", "sign"] }, { approved: ["derive", "sign", false] },
  { enabled: false }, { enforced: false }, { version: "v1.0.0" }, { op: "verify" },
  { bytes: new Uint8Array(63) },
])("discards a response with incomplete evidence %#", change => {
  expect(() => checkResponse("sign", { ...sign, ...change })).toThrow(LocalCryptoUnavailable);
});

it("accepts only the requested result shape and distinguishes an invalid signature from a failed provider", () => {
  const bytes = new Uint8Array(32);
  expect(checkResponse("sign", sign)).toBe(sign.bytes);
  for (const op of ["derive", "digest"]) {
    expect(checkResponse(op, { ...flags, op, approved: [op], bytes })).toBe(bytes);
    expect(() => checkResponse(op, { ...flags, op, approved: [op], bytes: [] })).toThrow(LocalCryptoUnavailable);
  }
  const pair = { ...flags, op: "generate", approved: ["generate"], publicKey: bytes, secretKey: bytes };
  expect(checkResponse("generate", pair).publicKey).toBe(bytes);
  expect(() => checkResponse("generate", { ...pair, secretKey: null })).toThrow(LocalCryptoUnavailable);
  const checked = { ...flags, op: "verify", approved: ["verify"] };
  expect(checkResponse("verify", { ...checked, valid: false })).toBe(false);
  expect(() => checkResponse("verify", checked)).toThrow(LocalCryptoUnavailable);
  expect(() => checkResponse("digest", null)).toThrow(LocalCryptoUnavailable);
});

it.each(["verify", "digest"])("requires the matching indicator for an offline %s result", op => {
  const response = { ...flags, op, valid: true, bytes: new Uint8Array(32) };
  for (const approved of [[], [op === "verify" ? "digest" : "verify"], [op, op], undefined]) {
    expect(() => checkResponse(op, { ...response, approved })).toThrow(LocalCryptoUnavailable);
  }
});

it("snapshots only the submitted bytes and clears the private copy after use", async () => {
  const key = Uint8Array.of(1, 2, 3);
  const message = Uint8Array.of(4);
  let copy;
  const run = serviceQueue(request => {
    copy = request;
    return [request.key[0], request.key.buffer.byteLength, request.message[0]];
  });
  const result = run({ op: "sign", key: key.subarray(1, 2), message });
  key[1] = 5;
  message[0] = 6;
  expect(await result).toEqual([2, 1, 4]);
  expect([copy.key[0], copy.message[0], key[1], message[0]]).toEqual([0, 0, 5, 6]);
});

it("stops queued and later work on the first failure without exposing raw diagnostics", async () => {
  const work = vi.fn(() => { throw new Error("internal details"); });
  const run = serviceQueue(work);
  const request = { op: "derive", key: new Uint8Array(32).fill(7) };
  const failures = await Promise.allSettled([run(request), run(request)]);
  for (const failure of failures) {
    expect(failure.reason).toBeInstanceOf(LocalCryptoUnavailable);
    expect(failure.reason.message).not.toContain("internal details");
  }
  await expect(run(request)).rejects.toThrow(LocalCryptoUnavailable);
  expect(work).toHaveBeenCalledTimes(1);
  expect(work.mock.calls[0][0].key.every(byte => byte === 0)).toBe(true);
});

it.each([
  ["enroll", ["generate", "wrapping-key", "seal", "open"]],
  ["protect", ["derive", "wrapping-key", "seal", "open"]],
  ["approve", ["open", "derive", "sign", "verify"]],
])("requires every indicated step for the isolated %s operation", (op, approved) => {
  const bytes = new Uint8Array(op === "approve" ? 64 : 100);
  const result = { ...flags, op, approved, bytes, ...(op === "approve" ? {} : { secretKey: new Uint8Array(32) }) };
  const checked = checkResponse(op, result);
  expect(op === "approve" ? checked : checked.vault).toBe(bytes);
  for (const step of approved) {
    expect(() => checkResponse(op, { ...result, approved: approved.filter(s => s !== step) })).toThrow(LocalCryptoUnavailable);
  }
  expect(() => checkResponse(op, { ...result, bytes: bytes.slice(1) })).toThrow(LocalCryptoUnavailable);
  if (op !== "approve") expect(() => checkResponse(op, { ...result, secretKey: null })).toThrow(LocalCryptoUnavailable);
});

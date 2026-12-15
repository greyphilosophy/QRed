import { LocalCryptoUnavailable } from "../../src/localCryptoError.js";

export const serviceError = () => new LocalCryptoUnavailable("Local cryptography unavailable. Stop this evaluation and check the installation.");

const services = {
  enroll: ["generate", "wrapping-key", "seal", "open"],
  protect: ["derive", "wrapping-key", "seal", "open"],
  approve: ["open", "derive", "sign", "verify"],
  generate: ["generate"], derive: ["derive"], sign: ["derive", "sign", "verify"],
  verify: ["verify"], digest: ["digest"],
};

function bytes(value, length) {
  return value instanceof Uint8Array && value.byteLength === length;
}

export function checkResponse(op, result) {
  const expected = services[op];
  if (!Array.isArray(expected) || result?.op !== op || result.version !== "v1.0.1" ||
      result.enabled !== true || result.enforced !== true ||
      !Array.isArray(result.approved) || result.approved.length !== expected.length ||
      !expected.every((service, i) => result.approved[i] === service)) throw serviceError();
  if (op === "generate") {
    if (!bytes(result.publicKey, 32) || !bytes(result.secretKey, 32)) throw serviceError();
    return { publicKey: result.publicKey, secretKey: result.secretKey };
  }
  if (op === "verify") {
    if (typeof result.valid !== "boolean") throw serviceError();
    return result.valid;
  }
  if (op === "enroll" || op === "protect") {
    if (!bytes(result.bytes, 100) || !bytes(result.secretKey, 32)) throw serviceError();
    return { vault: result.bytes, secretKey: result.secretKey };
  }
  const size = op === "approve" || op === "sign" ? 64 : 32;
  if (!bytes(result.bytes, size)) throw serviceError();
  return result.bytes;
}

export function serviceQueue(run) {
  let pending = Promise.resolve();
  let failed = false;
  return request => {
    const snapshot = { op: request.op };
    for (const field of ["key", "message", "signature"]) {
      if (request[field] !== undefined) snapshot[field] = new Uint8Array(request[field]);
    }
    const next = pending.then(async () => {
      try {
        if (failed) throw serviceError();
        return await run(snapshot);
      } catch {
        failed = true;
        throw serviceError();
      } finally {
        snapshot.key?.fill(0);
        snapshot.message?.fill(0);
      }
    });
    pending = next.catch(() => {});
    return next;
  };
}

function hex(text, length) {
  if (text.length !== length * 2) throw serviceError();
  return Uint8Array.from(text.match(/../g), pair => Number.parseInt(pair, 16));
}

export async function knownAnswers(sha256, verifyAsync) {
  const key = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", 32);
  const sig = hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
    "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b", 64);
  const hash = await sha256(new TextEncoder().encode("abc"));
  if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" ||
      !await verifyAsync(sig, new Uint8Array(), key) || await verifyAsync(sig, Uint8Array.of(1), key)) throw serviceError();
}

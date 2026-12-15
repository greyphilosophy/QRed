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

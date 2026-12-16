import { p256 } from "@noble/curves/nist.js";
import { bytesToHex, concatenate, hexToBytes, sha256, utf8 } from "../byteCodec.js";
import { licenseDirectory, requireLicense as check } from "./aamva.js";
import { recoveredKeys } from "./barcodeKeys.js";
import { recoveryPayload } from "./printedSignature.js";

function sample(text) {
  const card = licenseDirectory(text);
  const iin = text.slice(9, 15);
  check(iin !== "636014");
  const fields = [];
  for (const [type, contents] of card.files) {
    if (!type.startsWith("Z")) continue;
    for (const row of contents.split("\n")) {
      if (row.length >= 83 && row.startsWith(type)) fields.push(row.slice(0, 3));
    }
  }
  const [field] = fields;
  check(fields.length === 1 && (!recoveredKeys[iin] || recoveredKeys[iin].field === field));
  const number = card.optical.get("DAQ")?.trim().toUpperCase();
  check(number);
  return { iin, field, number, ...recoveryPayload(text, card, field) };
}

// SEC 1 §4.1.6. Both possible x coordinates and both y parities.
async function possibleKeys({ sig, message }) {
  const signature = p256.Signature.fromBytes(sig);
  const digest = await sha256(message);
  const keys = new Set();
  for (const id of [0, 1, 2, 3]) {
    try {
      const key = signature.addRecoveryBit(id).recoverPublicKey(digest);
      keys.add(bytesToHex(key.toBytes(true)));
    } catch {
      // Some recovery IDs have no corresponding point on P-256.
    }
  }
  return keys;
}

async function matches(point, { sig, message }) {
  const bytes = p256.Point.fromHex(point).toBytes(false);
  const key = await crypto.subtle.importKey("raw", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, message);
}

export function startKeyCheck(expected = "") {
  const fingerprint = expected.toLowerCase().replace(/[: ]/g, "");
  check(!expected || /^[0-9a-f]{64}$/.test(fingerprint));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const seen = new Set();
  let scope, candidates, count = 0, stopped = false, busy = false;

  return async text => {
    check(!stopped && !busy);
    busy = true;
    try {
      const input = sample(text);
      const { iin, field, number, sig } = input;
      check(!scope || (scope.iin === iin && scope.field === field));
      scope = { iin, field };
      const cardId = await sha256(concatenate([salt, utf8.encode(number)]));
      for (const id of [bytesToHex(cardId), bytesToHex(sig.subarray(0, 32))]) {
        check(!seen.has(id));
        seen.add(id);
      }

      if (count < 2) {
        const points = await possibleKeys(input);
        const common = new Set();
        for (const point of points) {
          if ((!candidates || candidates.has(point)) && await matches(point, input)) common.add(point);
        }
        check(count === 0 ? common.size > 0 : common.size === 1);
        candidates = common;
        return { count: ++count };
      }

      // Card three is a holdout. It can only check the already selected point.
      stopped = true;
      const [point] = candidates;
      check(await matches(point, input));
      const digest = bytesToHex(await sha256(hexToBytes(point, 33)));
      if (fingerprint && fingerprint !== digest) return { mismatch: true };
      return { count: 3, iin, field, point, digest, compared: !!fingerprint, known: recoveredKeys[iin]?.point === point };
    } catch {
      stopped = true;
      throw Error("Card set could not be verified");
    } finally {
      busy = false;
    }
  };
}

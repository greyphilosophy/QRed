import { bytesToHex, strictUtf8 } from "../byteCodec.js";
import { CHECK_PATH, fingerprint, NONCE_HEADER, readBounded } from "./transport.js";

const confirmations = new WeakMap();
export const HOUR = 60 * 60 * 1000;
const MAX_DRIFT = 60_000;

export async function confirmPublication(snapshot, bytes, options) {
  if (!globalThis.isSecureContext) return;
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const started = performance.now();
  const response = await fetch(CHECK_PATH, { ...options, headers: { [NONCE_HEADER]: nonce } });
  const check = JSON.parse(strictUtf8.decode(await readBounded(response, 512)));
  if (check.nonce !== nonce || check.sha256 !== await fingerprint(bytes)) return;
  const received = performance.now();
  const time = check.checkedAt;
  const uncertainty = received - started;
  if (!Number.isSafeInteger(time) || time < Date.parse(snapshot.issuedAt) ||
      Math.abs(time - Date.now()) > MAX_DRIFT || !(uncertainty >= 0 && uncertainty <= 12_000)) return;
  confirmations.set(snapshot, { time, received, uncertainty });
}

export function registryClock(snapshot) {
  const check = confirmations.get(snapshot);
  const wall = Date.now();
  if (!check) return { now: wall, uncertainty: 0 };
  const elapsed = performance.now() - check.received;
  const now = check.time + elapsed;
  if (!(elapsed >= 0 && elapsed + check.uncertainty < HOUR && Math.abs(now - wall) <= MAX_DRIFT)) {
    confirmations.delete(snapshot);
    return { now: wall, uncertainty: 0 };
  }
  return { now, checkedAt: check.time, uncertainty: check.uncertainty, deadline: check.time + HOUR - check.uncertainty };
}

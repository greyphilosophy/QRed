import { fingerprint } from "./transport.js";
import { utf8 } from "../byteCodec.js";

export const listLimit = 256 * 1024;
export const mirrorOrigin = "https://qred.org";
export const validPath = path => /^\/registry\/status\/[A-Za-z0-9_-]+\.json$/.test(path);

export function checkSource(list, source) {
  if (list.issuer !== source.issuer || list.id !== source.id ||
      list.publicKeyMultibase !== source.publicKeyMultibase || list.purposes.join() !== source.purpose ||
      (source.publish && list.credential.proof.verificationMethod !== source.publish.verificationMethod)) {
    throw Error("Unexpected status list");
  }
}

export function mirrorKey({ path, id, issuer, publicKeyMultibase, purpose, publish }) {
  return fingerprint(utf8.encode(JSON.stringify([path, id, issuer, publicKeyMultibase, purpose,
    publish.didDocument, publish.verificationMethod])));
}

export function publishAudience(key, digest, issued, expires) {
  return [mirrorOrigin + "/registry/status", key, digest, issued, expires].join(":");
}

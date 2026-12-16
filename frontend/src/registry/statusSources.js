import { isWebMethod } from "./identifiers.js";
import { fingerprint } from "./transport.js";
import { utf8 } from "../byteCodec.js";

export const listLimit = 256 * 1024;
export const mirrorOrigin = "https://qred.org";
export const validPath = path => /^\/registry\/status\/[A-Za-z0-9_-]+\.json$/.test(path);

export function validatePublication(source) {
  const { verificationMethod, didDocument } = source.publish;
  if (!validPath(source.path) || !isWebMethod(verificationMethod) ||
      verificationMethod.split("#")[0] !== source.issuer) throw Error("Invalid status verification method");
  const parts = source.issuer.slice(8).split(":");
  if (parts.length === 1) parts.push(".well-known");
  if (didDocument !== "https://" + parts.join("/") + "/did.json") throw Error("Expected issuer HTTPS evidence");
}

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

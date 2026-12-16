import { Inflate } from "pako/lib/inflate.js";
import { concatenate, decodeBase64Url, encodeBase64Url } from "../byteCodec.js";
import { caBases, caIssuer, caKey, caLength, caListId, caMethod } from "./california.js";
import { checkProof } from "./checkProof.js";
import { isIssuerDid, isIssuerMethod } from "./issuerKey.js";
import { VC } from "./paperTerms.js";
import { check, plain, record, timestamp } from "./profile.js";
import { listId, purposes, terseLength } from "./statusEntries.js";

const day = 86400000;

function expand(value, california) {
  check(typeof value === "string" && /^u[A-Za-z0-9_-]+$/.test(value));
  const bytes = decodeBase64Url(value.slice(1));
  check("u" + encodeBase64Url(bytes) === value);
  const chunkSize = 16384;
  const stream = new Inflate({ windowBits: 31, chunkSize });
  const chunks = [];
  const pages = new Map();
  const limit = california ? caLength / 8 : 1024 * 1024;
  let size = 0;
  stream.onData = chunk => {
    check(size + chunk.length <= limit);
    if (!california) chunks.push(chunk);
    else if (chunk.some(byte => byte)) pages.set(size / chunkSize, chunk);
    size += chunk.length;
  };
  check(stream.push(bytes, false) && stream.ended && !stream.err && !stream.strm.avail_in);
  check(size * 8 >= terseLength);
  if (!california) return concatenate(chunks);
  check(size === limit);
  return {
    length: size,
    at: index => pages.get(Math.floor(index / chunkSize))?.[index % chunkSize] ?? 0,
    every: predicate => {
      for (const [page, chunk] of pages) {
        if (!chunk.every((byte, i) => !byte || predicate(byte, page * chunkSize + i))) return false;
      }
      return true;
    },
  };
}

function listContext({ document }) {
  const context = document["@context"];
  check(Array.isArray(context) && context.length === 1 && context[0] === VC);
}

function signingKey(issuer, proof, key) {
  record(proof, ["type", "cryptosuite", "verificationMethod", "proofPurpose", "proofValue"], ["created"]);
  check(proof.type === "DataIntegrityProof" && proof.cryptosuite === "ecdsa-rdfc-2019" &&
    proof.proofPurpose === "assertionMethod" && /^z[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(plain(proof.proofValue)));
  const method = plain(proof.verificationMethod);
  const [did] = method.split("#");
  if (did.startsWith("did:key:")) {
    const embedded = did.slice(8);
    check(method === did || method === did + "#" + embedded);
    check(key === undefined || key === embedded);
    if (issuer !== did && !isIssuerDid(issuer)) listId(issuer);
    key = embedded;
  } else {
    check(isIssuerMethod(method) && did === issuer);
  }
  check(/^z[1-9A-HJ-NP-Za-km-z]{48}$/.test(plain(key)));
  return key;
}

export async function authenticateStatusList(credential, key) {
  const california = credential?.issuer === caIssuer;
  record(credential, ["@context", "id", "type", "issuer", "credentialSubject", "proof"],
    california ? ["validFrom", "validUntil", "name", "description"] : ["validFrom", "validUntil"]);
  listContext({ document: credential });
  const { type, credentialSubject: subject, proof } = credential;
  const id = listId(credential.id), issuer = plain(credential.issuer);
  check(Array.isArray(type) && type.length === 2 && type[0] === "VerifiableCredential" &&
    type[1] === "BitstringStatusListCredential");
  record(subject, ["type", "statusPurpose", "encodedList"], ["id", "ttl"]);
  check(subject.type === "BitstringStatusList" && typeof subject.encodedList === "string");
  if (subject.id !== undefined) check(new URL(plain(subject.id)).href === subject.id && subject.id !== id);
  const scope = Array.isArray(subject.statusPurpose) ? subject.statusPurpose : [subject.statusPurpose];
  check(scope.length && scope.length <= purposes.length && new Set(scope).size === scope.length &&
    scope.every(purpose => purposes.includes(purpose)));
  if (california) {
    if (credential.name !== undefined) plain(credential.name);
    if (credential.description !== undefined) plain(credential.description);
    const base = caBases.find(value => id.startsWith(value + "/revocation/"));
    check(id === caListId(base, Number(id.split("/").at(-1))) && scope.join() === "revocation");
    check(proof.verificationMethod === caMethod && (key === undefined || key === caKey));
    key = caKey;
  }
  const publicKeyMultibase = signingKey(issuer, proof, key);
  const issued = timestamp(proof.created === undefined ? credential.validFrom : proof.created);
  const from = credential.validFrom === undefined ? issued : Math.max(issued, timestamp(credential.validFrom));
  const until = credential.validUntil === undefined ? Infinity : timestamp(credential.validUntil);
  const ttl = subject.ttl === undefined ? day : subject.ttl;
  check(Number.isSafeInteger(ttl) && ttl > 0);
  const deadline = Math.min(until, issued + Math.min(day, ttl));
  check(from < deadline);
  check(await checkProof(credential, publicKeyMultibase, { ensureSuiteContext: listContext }));
  const bits = expand(subject.encodedList, california);
  return { id, issuer, publicKeyMultibase, issued, from, deadline, bits, purposes: [...scope].sort(),
    credential, identity: JSON.stringify([issuer, publicKeyMultibase, id]) };
}

export function checkUpdate(previous, next, now) {
  check(next.from <= now && now < next.deadline);
  if (!previous) return;
  if (previous.withheldAt) check(next.issued >= previous.withheldAt);
  check(next.identity === previous.identity && next.purposes.join() === previous.purposes.join() &&
    next.issued >= previous.issued && next.bits.length === previous.bits.length);
  if (previous.issued === next.issued) {
    check(next.from === previous.from && next.deadline === previous.deadline &&
      next.credential.credentialSubject.encodedList === previous.credential.credentialSubject.encodedList);
    return;
  }
  if (previous.purposes.some(purpose => purpose !== "suspension")) {
    check(previous.bits.every((byte, i) => (byte & next.bits.at(i)) === byte));
  }
}

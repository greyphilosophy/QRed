import { sha256, verifyAsync } from "#qred-verification";
import { bytesToHex, decodeBase64Url, encodeBase64Url, strictUtf8, utf8 } from "../byteCodec.js";
import { parseJson } from "../parseJson.js";
import { ED25519 } from "../signatureProfile.js";
import { accreditationKeys, ed25519 } from "./assertionKeys.js";
import { readKeyDocument, readPublicRecord } from "./keyTransport.js";
import { planLookup, providerDocument } from "./providers.js";

const grantType = "VerifiableAccreditationToAttest";
const resource = /^\/resources\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const named = /^\?resourceName=[a-zA-Z0-9._~-]{1,128}&resourceType=VerifiableAccreditationToAttest$/;
const display = s => typeof s === "string" && s.length > 0 && s.length <= 512 &&
  s === s.trim() && !/[\p{C}\p{Zl}\p{Zp}\uFFFD]/u.test(s);

function requireValid(ok) {
  if (!ok) throw Error("Unsupported or invalid cheqd accreditation");
}

export function accreditorPlan(did) {
  const plan = planLookup(did);
  return plan?.provider === "cheqd" && !plan.keyId ? plan : null;
}

export function accreditationPlan(input) {
  if (typeof input !== "string" || input.length > 320) return null;
  const [did] = input.split(/[/?]/);
  const owner = accreditorPlan(did);
  const path = input.slice(did.length);
  if (!owner || !(resource.test(path) || named.test(path))) return null;
  return { owner, url: owner.url + path };
}

export async function findAccreditations(did, signal) {
  const owner = accreditorPlan(did);
  requireValid(owner);
  return readKeyDocument(owner.url, signal, body => {
    const record = providerDocument(owner, body);
    requireValid(record?.id === did && !record.deactivated);
    const resources = body.didDocumentMetadata?.linkedResourceMetadata ?? [];
    requireValid(Array.isArray(resources));
    const found = new Map();
    for (const item of resources) {
      if (item?.resourceType !== grantType || (item.nextVersionId != null && item.nextVersionId !== "")) continue;
      const { resourceURI, resourceName } = item;
      if (accreditationPlan(resourceURI)?.owner.did !== did || !resource.test(resourceURI.slice(did.length))) continue;
      found.set(resourceURI, display(resourceName) ? resourceName : "");
    }
    return [...found].map(([address, name]) => ({ address, name }));
  });
}

function decode(part) {
  const bytes = decodeBase64Url(part);
  requireValid(encodeBase64Url(bytes) === part);
  return bytes;
}

function tokenFrom(bytes) {
  const input = strictUtf8.decode(bytes).trim();
  if (/^[\w-]+\./.test(input)) return input;
  const record = parseJson(bytes);
  if (typeof record === "string") return record;
  if (record?.proof?.type === "JwtProof2020") return record.proof.jwt;
  return record?.jwt;
}

function date(value) {
  requireValid(Number.isSafeInteger(value) && value > 0 && value < 253402300800);
  return value * 1000;
}

function readScope(scope) {
  const { schemaId, types, limitJurisdiction } = scope;
  requireValid(display(schemaId) && Array.isArray(types) && types.length && types.length <= 64 &&
    types.every(display) && (limitJurisdiction === undefined || display(limitJurisdiction)));
  return { schemaId, types, limitJurisdiction };
}

function readClaims(payload, authority) {
  const { iss, sub, vc, nbf, iat, exp } = payload;
  const subject = vc?.credentialSubject;
  const issuer = typeof vc?.issuer === "string" ? vc.issuer : vc?.issuer?.id;
  const did = sub ?? subject?.id;
  requireValid(subject && !Array.isArray(subject) && payload.aud === undefined && iss === authority && (vc.issuer === undefined || issuer === iss) &&
    accreditorPlan(did) && did !== iss && (subject.id === undefined || subject.id === did));
  requireValid(Array.isArray(vc.type) && vc.type.includes("VerifiableCredential") && vc.type.includes(grantType) &&
    vc.type.every(type => ["VerifiableCredential", "VerifiableAttestation", "VerifiableAccreditation", grantType].includes(type)));
  const from = date(nbf ?? iat);
  const until = exp === undefined ? Infinity : date(exp);
  requireValid(until > from && (iat === undefined || (date(iat) < until && date(iat) <= Date.now())));
  for (const [field, expected] of [["validFrom", from], ["issuanceDate", from], ["expirationDate", until], ["validUntil", until]]) {
    if (vc[field] !== undefined) requireValid(typeof vc[field] === "string" && Date.parse(vc[field]) === expected);
  }
  const scopes = subject.accreditedFor;
  requireValid(Array.isArray(scopes) && scopes.length && scopes.length <= 64);
  const name = display(subject.name) && subject.name.length <= 160 ? subject.name : null;
  return { did, name, from, until, scopes: scopes.map(readScope) };
}

export async function verifyAccreditation(address, jwt, keys) {
  const plan = accreditationPlan(address);
  requireValid(plan);
  const { owner } = plan;
  requireValid(typeof jwt === "string" && jwt.length <= 65536 && /^[\w-]{1,1024}\.[\w-]+\.[\w-]{86}$/.test(jwt));
  const [head, body, proof] = jwt.split(".");
  const header = parseJson(decode(head));
  requireValid(header.alg === "EdDSA" && (header.typ === undefined || ["JWT", "vc+jwt"].includes(header.typ)) &&
    Object.keys(header).every(key => ["alg", "typ", "kid"].includes(key)));
  const candidates = keys.filter(key => {
    const method = planLookup(key.id);
    return key.algorithm === ED25519 && method?.did === owner.did && method.keyId &&
      (header.kid === undefined || header.kid === key.id);
  });
  requireValid(candidates.length === 1);
  const { id, publicKey } = candidates[0];
  const bytes = decode(publicKey);
  ed25519(bytes);
  requireValid(await verifyAsync(decode(proof), utf8.encode(head + "." + body), bytes, { zip215: false }));
  const claims = readClaims(parseJson(decode(body)), owner.did);
  return { address, jwt, id, publicKey, authority: owner.did, fingerprint: bytesToHex(await sha256(bytes)), ...claims };
}

export async function readAccreditation(address, signal) {
  const plan = accreditationPlan(address);
  requireValid(plan);
  const { owner, url } = plan;
  const keys = await readKeyDocument(owner.url, signal, body => accreditationKeys(owner, providerDocument(owner, body)));
  requireValid(keys.some(key => key.algorithm === ED25519));
  const jwt = await readPublicRecord(url, signal, tokenFrom);
  const grant = await verifyAccreditation(address, jwt, keys);
  const checkedAt = Date.now();
  requireValid(grant.from <= checkedAt && checkedAt < grant.until);
  return { ...grant, checkedAt };
}

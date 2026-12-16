import { encode, Tagged } from "cborg";
import { bytesEqual } from "../byteCodec.js";
import { nearbyField, missingFields } from "./nearbyLicense.js";
import { readCbor, readTime, record, text, requireMdoc as check } from "./cbor.js";
import { checkDocumentSigner } from "./certificates.js";
import { RevokedSignerError } from "./signerRevocation.js";
import { importDevicePublicKey } from "./deviceKey.js";
import { verifyDevicePresentation } from "./devicePresentation.js";

export { MAX_MDOC_BYTES } from "./cbor.js";

const digestSizes = new Map([["SHA-256", 32], ["SHA-384", 48], ["SHA-512", 64]]);

function embedded(value) {
  check(value instanceof Tagged && value.tag === 24);
  return readCbor(value.value);
}

function readValidity(value) {
  record(value, ["signed", "validFrom", "validUntil"], ["expectedUpdate"]);
  const signed = readTime(value.get("signed")), from = readTime(value.get("validFrom"));
  const until = readTime(value.get("validUntil"));
  check(signed <= from && from < until);
  if (value.has("expectedUpdate")) readTime(value.get("expectedUpdate"));
  return { signed, from, until };
}

function checkDeviceEnvelope(deviceSigned) {
  record(deviceSigned, ["nameSpaces", "deviceAuth"]);
  const spaces = embedded(deviceSigned.get("nameSpaces"));
  check(spaces instanceof Map && spaces.size <= 32);
  for (const [namespace, items] of spaces) {
    text(namespace);
    check(items instanceof Map && items.size > 0);
    for (const identifier of items.keys()) text(identifier);
  }
  const auth = deviceSigned.get("deviceAuth");
  check(auth instanceof Map && auth.size === 1 && (auth.has("deviceMac") || auth.has("deviceSignature")));
  const proof = auth.values().next().value;
  check(Array.isArray(proof) && proof.length === 4);
  const [headers, unprotected, payload, signature] = proof;
  check(readCbor(headers) instanceof Map && unprotected instanceof Map &&
    payload === null && signature instanceof Uint8Array && signature.length > 0);
}

function documentEnvelope(root, nearbyFields) {
  check(root instanceof Map);
  if (root.has("issuerAuth")) return { issuerSigned: root };
  record(root, ["version", "documents", "status"]);
  check(root.get("version") === "1.0" && root.get("status") === 0);
  const documents = root.get("documents");
  check(Array.isArray(documents) && documents.length === 1);
  const document = record(documents[0], ["docType", "issuerSigned", "deviceSigned"], nearbyFields ? ["errors"] : []);
  const deviceSigned = document.get("deviceSigned");
  checkDeviceEnvelope(deviceSigned);
  return { issuerSigned: document.get("issuerSigned"), outerType: text(document.get("docType")), deviceSigned,
    errors: document.get("errors") };
}

function readIssuerAuth(auth) {
  check(Array.isArray(auth) && auth.length === 4);
  const [headers, unprotected, payload, signature] = auth;
  check(record(readCbor(headers), [1]).get(1) === -7);
  const certificate = record(unprotected, [33]).get(33);
  check(certificate instanceof Uint8Array && certificate.length > 0 && certificate.length <= 16384);
  check(signature instanceof Uint8Array && signature.length === 64);
  const mso = record(embedded(readCbor(payload)),
    ["version", "digestAlgorithm", "valueDigests", "deviceKeyInfo", "docType", "validityInfo"]);
  check(mso.get("version") === "1.0");
  return { headers, payload, signature, chain: [certificate], mso };
}

function digestId(id) {
  return Number.isInteger(id) && id >= 0 && id < 2 ** 31;
}

function checkDigestTable(table, algorithm) {
  const length = digestSizes.get(algorithm);
  check(length && table instanceof Map && table.size > 0 && table.size <= 32);
  for (const [namespace, digests] of table) {
    text(namespace);
    check(digests instanceof Map && digests.size > 0);
    for (const [id, digest] of digests) {
      check(digestId(id) && digest instanceof Uint8Array && digest.length === length);
    }
  }
}

function fieldValue(value) {
  if (value instanceof Tagged) {
    check(value.tag === 0 || value.tag === 1004);
    return text(value.value);
  }
  if (typeof value === "string") return value === "" ? "(empty text)" : text(value, 4096);
  if (value instanceof Uint8Array) return `Binary data (${value.length} bytes)`;
  if (Array.isArray(value)) return `List (${value.length} items)`;
  if (value instanceof Map) return `Record (${value.size} entries)`;
  return String(value);
}

async function disclosedFields(spaces, table, algorithm, nearby) {
  const fields = [];
  for (const [namespace, items] of spaces) {
    if (nearby) check(Array.isArray(items) && items.length > 0, "disclosure");
    const digests = table.get(namespace);
    check(digests && Array.isArray(items) && items.length > 0 && fields.length + items.length <= 256);
    const identifiers = new Set(), ids = new Set();
    for (const tagged of items) {
      const item = record(embedded(tagged), ["digestID", "random", "elementIdentifier", "elementValue"]);
      const id = item.get("digestID"), random = item.get("random"), identifier = text(item.get("elementIdentifier"));
      check(digestId(id) && !ids.has(id) && !identifiers.has(identifier) &&
        random instanceof Uint8Array && random.length >= 16);
      ids.add(id);
      identifiers.add(identifier);
      const expected = digests.get(id);
      const digest = new Uint8Array(await crypto.subtle.digest(algorithm, tagged.encoded));
      check(expected && bytesEqual(digest, expected), "digest");
      const data = item.get("elementValue");
      if (nearby) {
        fields.push(nearbyField(namespace, identifier, data, nearby));
        continue;
      }
      const field = { namespace, identifier, value: fieldValue(data) };
      if (typeof data === "boolean") field.typedValue = data;
      if (!(data instanceof Tagged || typeof data === "boolean" || typeof data === "number" ||
          (typeof data === "string" && data.trim()))) field.comparable = false;
      fields.push(field);
    }
  }
  return fields;
}

export async function verifyMdoc(bytes, { now = Date.now(), trustAnchors, sessionTranscript, readerPrivateKey, nearbyFields } = {}) {
  check(Number.isFinite(now));
  check(!nearbyFields || readerPrivateKey !== undefined, "device");
  check(readerPrivateKey === undefined || sessionTranscript !== undefined, "device");
  const { issuerSigned, outerType, deviceSigned, errors } = documentEnvelope(readCbor(bytes), nearbyFields);
  if (nearbyFields) check(issuerSigned instanceof Map && issuerSigned.has("nameSpaces"), "disclosure");
  record(issuerSigned, ["issuerAuth", "nameSpaces"]);
  const { headers, payload, signature, chain, mso } = readIssuerAuth(issuerSigned.get("issuerAuth"));
  const docType = text(mso.get("docType"));
  check(outerType === undefined || outerType === docType);
  const validity = readValidity(mso.get("validityInfo"));
  const algorithm = mso.get("digestAlgorithm"), table = mso.get("valueDigests");
  checkDigestTable(table, algorithm);
  const keyInfo = record(mso.get("deviceKeyInfo"), ["deviceKey"], ["keyAuthorizations", "keyInfo"]);
  const deviceKey = keyInfo.get("deviceKey");
  const devicePublicKey = await importDevicePublicKey(deviceKey);
  const spaces = issuerSigned.get("nameSpaces");
  check(spaces instanceof Map && spaces.size > 0 && spaces.size <= 32);
  for (const namespace of spaces.keys()) check(table.has(namespace));

  const signer = await checkDocumentSigner(chain, { now, signed: validity.signed, docType,
    namespaces: [...spaces.keys()], trustAnchors });
  const toVerify = encode(["Signature1", headers, new Uint8Array(), payload]);
  check(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, signer.publicKey, signature, toVerify), "signature");
  check(now >= validity.from && now <= validity.until, "validity");
  const nearby = nearbyFields && { requested: nearbyFields, signer, validFrom: validity.from };
  const fields = await disclosedFields(spaces, table, algorithm, nearby);
  let deviceAuthenticated = false;
  if (sessionTranscript !== undefined) {
    check(deviceSigned, "device");
    deviceAuthenticated = await verifyDevicePresentation({ deviceSigned, deviceKey, devicePublicKey, docType, sessionTranscript, readerPrivateKey })
      .catch(() => false);
    check(deviceAuthenticated === true, "device");
  }
  if (signer.revocation?.status === "revoked") throw new RevokedSignerError(signer.revocation);
  return { docType, fields, issuerTrusted: signer.trusted, issuerName: signer.issuer, deviceAuthenticated,
    ...(signer.testSigner && { testSigner: true }),
    ...(nearbyFields && { notProvided: missingFields(docType, fields, nearbyFields, errors) }),
    ...(signer.revocation && { revocation: signer.revocation }),
    ...(signer.issuerSource && { issuerSource: signer.issuerSource }),
    validFrom: new Date(validity.from).toISOString(), validUntil: new Date(validity.until).toISOString() };
}

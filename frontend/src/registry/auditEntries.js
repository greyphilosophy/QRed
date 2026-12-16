import { bytesToHex, decodeBase64Url, utf8 } from "../byteCodec.js";
import { fingerprint } from "./transport.js";
import directory from "./vci/vci_snapshot.json" with { type: "json" };
import domains from "./dotgov/domains.json" with { type: "json" };
import banks from "./fdic/domains.json?raw";
import organizations from "./ror/domains.json?raw";

const metadataDirectories = ["dotgov", "ror", "fdic"];

function healthKeys() {
  const counts = new Map();
  for (const row of directory.issuerInfo) {
    for (const { kid } of row.keys) counts.set(kid, (counts.get(kid) ?? 0) + 1);
  }
  return directory.issuerInfo.flatMap(({ issuer, keys, lastRetrieved, crls }) => {
    const entry = { kind: "vci", name: issuer.name, identifier: issuer.iss, retrievedAt: lastRetrieved };
    if (!keys.length) return [{ ...entry, use: "No key in this snapshot" }];
    return keys.map(({ kid, x, y }) => ({
      ...entry, keyId: kid, sha256: bytesToHex(decodeBase64Url(kid)),
      fingerprintOf: "JWK thumbprint (crv, kty, x, y)", issuerCount: counts.get(kid),
      revocationCounter: crls?.find(list => list.kid === kid)?.ctr,
      use: x.length !== 43 || y.length !== 43 ? "Excluded · unsupported coordinate length"
        : lastRetrieved !== directory.time ? "SMART Health Card · historical key" : "SMART Health Card · listed key",
    }));
  });
}

export function auditEntries(audit, kind) {
  if (kind === "vci") return healthKeys();
  if (metadataDirectories.includes(kind)) {
    const data = kind === "dotgov" ? domains : JSON.parse(kind === "ror" ? organizations : banks);
    return Object.entries(data).map(([identifier, value]) => {
      const [name, recordId] = Array.isArray(value) ? value : [value];
      return { kind, identifier, name, recordId, use: "Directory context only" };
    });
  }
  return audit.records.filter(row => row.kind === kind);
}

export async function auditRecord({ commit, audit }, row) {
  const record = { commit, ...audit.directories[row.kind], ...row };
  if (metadataDirectories.includes(row.kind)) {
    const value = row.recordId ? [row.name, row.recordId] : row.name;
    record.fingerprintOf = "UTF-8 compact JSON [host, directory value]";
    record.sha256 = await fingerprint(utf8.encode(JSON.stringify([row.identifier, value])));
  }
  return record;
}

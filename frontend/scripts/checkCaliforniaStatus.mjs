import { parseJson } from "../src/parseJson.js";
import { readBounded } from "../src/registry/transport.js";
import { californiaSources, downloadCalifornia } from "../src/registry/californiaStatus.js";
import { caIssuer, caKey, caMethod } from "../src/vc/california.js";
import { authenticateStatusList, checkUpdate } from "../src/vc/statusList.js";

export async function checkCaliforniaStatus() {
  const signal = AbortSignal.timeout(60000);
  const response = await fetch("https://credentials.dmv.ca.gov/.well-known/did.json", {
    signal, redirect: "error", credentials: "omit", cache: "no-store",
  });
  const did = parseJson(await readBounded(response, 65536));
  const methods = did.verificationMethod.filter(method => method.id === caMethod);
  if (did.id !== caIssuer || methods.length !== 1 || methods[0].controller !== caIssuer ||
      methods[0].type !== "Multikey" || methods[0].publicKeyMultibase !== caKey ||
      !Array.isArray(did.assertionMethod) || !did.assertionMethod.includes(caMethod)) {
    throw Error("Review the California DMV barcode key");
  }
  for (const source of californiaSources) {
    const list = await authenticateStatusList(parseJson(await downloadCalifornia(source, signal)), caKey);
    if (list.id !== source.id || list.issuer !== caIssuer) throw Error("Unexpected California list");
    checkUpdate(null, list, Date.now());
  }
}

if (import.meta.main) {
  try {
    await checkCaliforniaStatus();
    console.log("Verified the DMV key and " + californiaSources.length + " current California revocation list(s).");
  } catch {
    console.error("California DMV check failed. Review source availability, caching policy, key and signed list validity.");
    process.exitCode = 1;
  }
}

import { strictUtf8 } from "../byteCodec.js";
import { readBounded } from "../registry/transport.js";
import { assertionKeys } from "./assertionKeys.js";
import { planLookup, providerDocument } from "./providers.js";

export { planLookup };
const MAX_BYTES = 128 * 1024;
const TIMEOUT = 10000;

function parseDocument(bytes) {
  const text = strictUtf8.decode(bytes);
  const document = JSON.parse(text);
  // Scan object member names after syntax validation.
  const objects = [];
  for (const [part, name] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}]/g)) {
    if (part === "{") objects.push(new Set());
    else if (part === "}") objects.pop();
    else if (part.endsWith(":")) {
      const names = objects.at(-1), field = JSON.parse(name);
      if (names.has(field)) throw Error("Duplicate field");
      names.add(field);
    }
  }
  return document;
}

export async function lookupKeys(plan, { signal } = {}) {
  const request = planLookup(plan?.keyId || plan?.did);
  if (!request || Object.keys(request).some(field => request[field] !== plan[field])) throw Error("Invalid lookup plan");
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw Error("Lookup cancelled");
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, TIMEOUT);
  try {
    const response = await fetch(request.url, {
      mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", redirect: "error", signal: controller.signal,
    });
    const body = parseDocument(await readBounded(response, MAX_BYTES));
    const keys = await assertionKeys(request, providerDocument(request, body));
    if (controller.signal.aborted) throw Error("Lookup cancelled");
    return keys;
  } catch {
    throw Error("Could not read the issuer's public keys.");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

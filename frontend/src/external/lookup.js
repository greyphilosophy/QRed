import { strictUtf8 } from "../byteCodec.js";
import { readBounded } from "../registry/transport.js";
import { assertionKeys } from "./assertionKeys.js";
import { lookupIdentifier, planNativeLookup, providerDocument, samePlan } from "./providers.js";
import { accountKeys } from "./sshKeys.js";

export { planLookup } from "./providers.js";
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
  const request = planNativeLookup(lookupIdentifier(plan));
  if (!samePlan(request, plan)) throw Error("Invalid lookup plan");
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
    if (request.accountId && (response.headers.get("x-next-page") ||
        /\brel\s*=\s*"?next\b/i.test(response.headers.get("link") ?? ""))) {
      throw Error("Incomplete account key list");
    }
    const keys = request.accountId ? accountKeys(request, body)
      : await assertionKeys(request, providerDocument(request, body));
    if (controller.signal.aborted) throw Error("Lookup cancelled");
    return keys;
  } catch {
    throw Error("Could not read the issuer's public keys.");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

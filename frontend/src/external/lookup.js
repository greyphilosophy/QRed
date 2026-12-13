import { readKeyDocument } from "./keyTransport.js";
import { assertionKeys } from "./assertionKeys.js";
import { lookupIdentifier, planNativeLookup, providerDocument, samePlan } from "./providers.js";
import { accountKeys } from "./sshKeys.js";

export { planLookup } from "./providers.js";

export async function lookupKeys(plan, { signal } = {}) {
  const request = planNativeLookup(lookupIdentifier(plan));
  if (!samePlan(request, plan)) throw Error("Invalid lookup plan");
  return readKeyDocument(request.url, signal, (body, headers) => {
    if (request.accountId && (headers.get("x-next-page") ||
        /\brel\s*=\s*"?next\b/i.test(headers.get("link") ?? ""))) {
      throw Error("Incomplete account key list");
    }
    return request.accountId ? accountKeys(request, body)
      : assertionKeys(request, providerDocument(request, body));
  });
}

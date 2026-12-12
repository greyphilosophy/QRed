import { decode as fromBase58 } from "base58-universal";
import { ED25519 } from "../signatureProfile.js";
import { domainName, isSealDid, isWebDid, signingAccount } from "../registry/identifiers.js";

export const ACCOUNT_PAGE_SIZE = 100;

function webAddress(did) {
  if (!isWebDid(did)) return null;
  const [, , host, ...path] = did.split(":");
  return `https://${host}/${path.length ? path.join("/") : ".well-known"}/did.json`;
}

function cheqdAddress(did) {
  const match = /^did:cheqd:mainnet:([a-zA-Z0-9-]+)$/.exec(did);
  if (!match) return null;
  const id = match[1];
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
  if (!uuid && !(/^[1-9A-HJ-NP-Za-km-z]{16,22}$/.test(id) && fromBase58(id).length === 16)) return null;
  return "https://resolver.cheqd.net/1.0/identifiers/" + did;
}

const providers = [
  { provider: "did:web", method: "did:web", address: webAddress, document: body => body },
  { provider: "cheqd", method: "did:cheqd:mainnet", address: cheqdAddress, document: body => {
    if (body?.didResolutionMetadata?.error || body?.didDocumentMetadata?.deactivated) return null;
    return body?.didDocument;
  } },
];

export const supportedDidMethods = new Intl.ListFormat("en", { type: "disjunction" }).format(providers.map(entry => entry.method));

export function planLookup(input) {
  if (!isSealDid(input)) return null;
  const [did, fragment] = input.split("#");
  for (const { provider, address } of providers) {
    const url = address(did);
    if (!url) continue;
    if (!URL.canParse(url)) return null;
    const target = new URL(url), host = target.hostname;
    if (target.protocol !== "https:" || target.href !== url || target.username || target.password ||
        target.port || target.search || target.hash || !domainName(host) ||
        /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa|onion|invalid|alt)$/.test(host)) return null;
    return Object.freeze({ did, keyId: fragment ? input : "", provider, host, url });
  }
  return null;
}

export function planNativeLookup(input, algorithm = ED25519) {
  const account = algorithm === ED25519 && signingAccount(input);
  if (!account) return planLookup(input);
  const { provider, username } = account;
  const url = provider === "GitHub"
    ? `https://api.github.com/users/${username}/ssh_signing_keys?per_page=${ACCOUNT_PAGE_SIZE}`
    : `https://gitlab.com/api/v4/users/${username}/keys?per_page=${ACCOUNT_PAGE_SIZE}`;
  return Object.freeze({ ...account, host: new URL(url).hostname, url });
}

export function lookupIdentifier(plan) {
  return plan?.accountId || plan?.keyId || plan?.did;
}

export function samePlan(expected, supplied) {
  return Boolean(expected && supplied && Object.keys(expected).every(field => expected[field] === supplied[field]));
}

export function providerDocument(plan, body) {
  return providers.find(entry => entry.provider === plan.provider).document(body);
}

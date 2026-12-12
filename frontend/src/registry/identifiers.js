export const token = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);

export const MAX_ISSUER_DID_BYTES = 256;

// Stable signed-record syntax. Provider availability and address rules are separate.
export function isSealDid(value) {
  if (typeof value !== "string" || value.length > MAX_ISSUER_DID_BYTES) return false;
  const [did, fragment, extra] = value.split("#");
  return extra === undefined && (fragment === undefined || token(fragment)) &&
    /^did:[a-z0-9]+(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)+$/.test(did);
}

export function domainName(name) {
  return typeof name === "string" && name.length <= 253 && /\.[a-z]{2,63}$/.test(name) &&
    name.split(".").every(part => !part.startsWith("xn--") && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}

export function isWebDid(id) {
  if (typeof id !== "string" || id.length > 256 || !id.startsWith("did:web:")) return false;
  const [domain, ...path] = id.slice(8).split(":");
  return domainName(domain) && path.length <= 8 && path.every(token);
}

export function isWebMethod(id) {
  if (typeof id !== "string" || id.length > 256) return false;
  const [controller, fragment, extra] = id.split("#");
  return extra === undefined && isWebDid(controller) && token(fragment);
}

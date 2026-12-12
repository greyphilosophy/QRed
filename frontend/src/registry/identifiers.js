export const token = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);

export const MAX_ISSUER_DID_BYTES = 256;

// Stable signed-record syntax. Provider availability and address rules are separate.
export function isSealDid(value) {
  if (typeof value !== "string" || value.length > MAX_ISSUER_DID_BYTES) return false;
  const [did, fragment, extra] = value.split("#");
  return extra === undefined && (fragment === undefined || token(fragment)) &&
    /^did:[a-z0-9]+(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)+$/.test(did);
}

// Native account locators share the signed identifier slot but are separate from DIDs.
export function signingAccount(value) {
  if (typeof value !== "string" || value.length > MAX_ISSUER_DID_BYTES) return null;
  const [scheme, username, extra] = value.split(":");
  if (!username || extra !== undefined) return null;
  if (scheme === "github" && username.length <= 39 && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(username)) {
    return { provider: "GitHub", username, accountId: value };
  }
  if (scheme === "gitlab" && username.length >= 2 && /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(username)
      && !/^\d+$/.test(username) && !/\.(git|atom)$/i.test(username)) {
    return { provider: "GitLab", username, accountId: value };
  }
  return null;
}

export function isSealIdentifier(value, version) {
  return version !== "4" && (isSealDid(value) || (version === "3" && !!signingAccount(value)));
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

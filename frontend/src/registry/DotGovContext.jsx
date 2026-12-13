import { domainName, isWebMethod } from "./identifiers.js";
import domains from "./dotgov/domains.json" with { type: "json" };
import release from "./dotgov/release.json" with { type: "json" };

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

function addressHost(email) {
  if (typeof email !== "string" || email.length > 254) return;
  const match = /^[a-zA-Z0-9_.+%-]+@([a-zA-Z0-9.-]+)$/.exec(email);
  return match?.[1].toLowerCase();
}

function methodHost(id) {
  if (isWebMethod(id)) return id.split("#")[0].split(":")[2];
}

export function DotGovContext({ source, listedMethod, email }) {
  let host;
  if (source) {
    if (source.provider !== "did:web" || source.host !== methodHost(source.id)) return null;
    host = source.host;
  } else {
    host = email ? addressHost(email) : methodHost(listedMethod);
  }
  if (!domainName(host) || !host.endsWith(".gov")) return null;
  const domain = host.split(".").slice(-2).join(".");
  if (!Object.hasOwn(domains, domain)) return null;
  return <p className="photo-note">
    {host === domain ? "Registered domain" : "Parent domain"} <bdi dir="ltr">{domain}</bdi> · <bdi>{domains[domain]}</bdi><br />
    CISA .gov directory · <time dateTime={release.publishedAt}>{date.format(new Date(release.publishedAt))}</time><br />
    This domain registration does not verify the signer or their authority.
  </p>;
}

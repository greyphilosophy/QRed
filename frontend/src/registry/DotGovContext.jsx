import { domainName, isWebMethod } from "./identifiers.js";
import domains from "./dotgov/domains.json" with { type: "json" };
import release from "./dotgov/release.json" with { type: "json" };
import rorData from "./ror/domains.json?raw";
import ror from "./ror/release.json" with { type: "json" };

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
let organizations;

function addressHost(email) {
  if (typeof email !== "string" || email.length > 254) return;
  const match = /^[a-zA-Z0-9_.+%-]+@([a-zA-Z0-9.-]+)$/.exec(email);
  return match?.[1].toLowerCase();
}

function methodHost(id) {
  if (isWebMethod(id)) return id.split("#")[0].split(":")[2];
}

function organizationFor(host) {
  organizations ??= JSON.parse(rorData);
  return Object.hasOwn(organizations, host) ? organizations[host] : null;
}

function Published({ snapshot }) {
  return <time dateTime={snapshot.publishedAt}>{date.format(new Date(snapshot.publishedAt))}</time>;
}

export function DotGovContext({ source, listedMethod, email }) {
  let host;
  if (source) {
    if (source.provider !== "did:web" || source.host !== methodHost(source.id)) return null;
    host = source.host;
  } else {
    host = email ? addressHost(email) : methodHost(listedMethod);
  }
  if (!domainName(host)) return null;
  const organization = organizationFor(host);
  const domain = host.split(".").slice(-2).join(".");
  const registered = domain.endsWith(".gov") && Object.hasOwn(domains, domain);
  if (!organization && !registered) return null;
  return <p className="photo-note">
    {organization && <>
      Organization for <bdi dir="ltr">{host}</bdi> · <bdi>{organization[0]}</bdi><br />
      Research Organization Registry · <bdi dir="ltr">{organization[1]}</bdi> · <Published snapshot={ror} /><br />
    </>}
    {registered && <>
      {host === domain ? "Registered domain" : "Parent domain"} <bdi dir="ltr">{domain}</bdi> · <bdi>{domains[domain]}</bdi><br />
      CISA .gov directory · <Published snapshot={release} /><br />
    </>}
    A domain match does not verify the signer or their authority.{organization && " Confirm employment separately."}
  </p>;
}

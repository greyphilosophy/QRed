const releaseDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export function MobileTrustInfo({ provider, release: { version, publishedAt, publishedMonth, checkedAt, source, sha256, certificateSha256 } }) {
  const direct = publishedMonth !== undefined;
  const date = publishedMonth || publishedAt;
  return <p className="verification-note mdoc-trust-info">
    <strong><bdi>{provider}</bdi>{version && <> v{version}</>}</strong>
    {direct ? " · Offline issuer certificate" : " · Offline issuer list"}<br />
    {date ? <>Published <time dateTime={date}>{(direct ? month : releaseDate).format(new Date(date))}</time></>
      : "Publication date unavailable"}<br />
    Checked for this QRed release <time dateTime={checkedAt}>{releaseDate.format(new Date(checkedAt))}</time>
    {source && <><br />{direct ? "Issuing authority publication" : "Certificate source recorded by " + provider}<br /><bdi>{source}</bdi></>}
    {certificateSha256 && !direct && <><br />Certificate SHA-256<br /><code>{certificateSha256}</code></>}
    {sha256 && <><br />{direct ? "Certificate" : "List"} SHA-256<br /><code>{sha256}</code></>}
  </p>;
}

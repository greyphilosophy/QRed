const releaseDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export function MobileTrustInfo({ provider, release: { version, publishedAt, publishedMonth, checkedAt, source, sha256 } }) {
  return <p className="verification-note mdoc-trust-info">
    <strong><bdi>{provider}</bdi>{version && <> v{version}</>}</strong>
    {publishedMonth ? " · Offline state certificate" : " · Offline issuer list"}<br />
    Published {publishedMonth
      ? <time dateTime={publishedMonth}>{month.format(new Date(publishedMonth))}</time>
      : <time dateTime={publishedAt}>{releaseDate.format(new Date(publishedAt))}</time>}<br />
    Checked for this QRed release <time dateTime={checkedAt}>{releaseDate.format(new Date(checkedAt))}</time>
    {source && <><br />{publishedMonth ? "State publication" : "Certificate source recorded by " + provider}<br /><bdi>{source}</bdi></>}
    {sha256 && <><br />{publishedMonth ? "Certificate" : "List"} SHA-256<br /><code>{sha256}</code></>}
  </p>;
}

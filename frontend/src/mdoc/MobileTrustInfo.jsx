const releaseDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export function MobileTrustInfo({ provider, release: { version, publishedAt, checkedAt, source, sha256 } }) {
  return <p className="verification-note mdoc-trust-info">
    <strong><bdi>{provider}</bdi> v{version}</strong> · Offline issuer list<br />
    Published <time dateTime={publishedAt}>{releaseDate.format(new Date(publishedAt))}</time><br />
    Checked for this QRed release <time dateTime={checkedAt}>{releaseDate.format(new Date(checkedAt))}</time>
    {source && <><br />Certificate source recorded by {provider}<br /><bdi>{source}</bdi></>}
    {sha256 && <><br />List SHA-256<br /><code>{sha256}</code></>}
  </p>;
}

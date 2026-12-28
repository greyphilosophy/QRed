import { RegistryAudit } from "./RegistryAudit.jsx";
import { StatusSources } from "./StatusSources.jsx";
import { downloadJson } from "../restricted/download.js";
import { MobileTrustInfo } from "../mdoc/MobileTrustInfo.jsx";
import { stateAuthorities, trustRelease } from "../mdoc/mobileTrustData.js";
import lists from "./crl/lists.json" with { type: "json" };
import revocations from "./crl/release.json" with { type: "json" };
import domains from "./dotgov/release.json" with { type: "json" };
import fdic from "./fdic/release.json" with { type: "json" };
import ror from "./ror/release.json" with { type: "json" };
import vci from "./vci/release.json" with { type: "json" };

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

function Source({ title, links, children }) {
  return <details>
    <summary>{title}</summary>
    {children}
    <div className="qred-policy-links">
      <nav aria-label={title}>
        {links.map(([url, label]) =>
          <a key={url} href={url} target="_blank" rel="noopener noreferrer">{label}</a>)}
      </nav>
    </div>
  </details>;
}

function UtcDate({ value }) {
  return <time dateTime={value}>{date.format(new Date(value))}</time>;
}

function DirectoryDates({ release }) {
  return <p className="qred-directory-dates">
    {release.publishedAt && <>Published <UtcDate value={release.publishedAt} /><br /></>}
    Checked for this QRed release <UtcDate value={release.checkedAt} /><br />
    List SHA-256<br /><code>{release.sha256}</code>
  </p>;
}

function RevocationLists() {
  return <Source title="Mobile license signer revocations" links={[
    ["/registry/crl/lists.json", "Signed lists and source records"],
    ["/registry/crl/release.json", "Release and digest"],
  ]}>
    <p>These lists cover document signer certificates only. They cannot establish whether an individual license is valid.</p>
    <p>QRed blocks listed certificates even after an update is due. Otherwise, a missing or out-of-date list leaves revocation status unknown.</p>
    {lists.map(list => <p className="qred-directory-dates" key={list.issuerSha256}>
      <strong><bdi>{list.issuer}</bdi></strong> · {list.province} {list.wallet}<br />
      Root SHA-256 <code>{list.issuerSha256}</code> · {list.number === null ? "Unnumbered list" : "List " + list.number}<br />
      Published <UtcDate value={list.thisUpdate} /><br />
      Next update due <UtcDate value={list.nextUpdate} /><br />
      Checked <UtcDate value={list.checkedAt} /><br />
      <a href={list.source} target="_blank" rel="noopener noreferrer">{list.wallet ? "Publisher’s mobile ID page" : "Publisher’s list"}</a>
    </p>)}
    <DirectoryDates release={revocations} />
  </Source>;
}

const index = JSON.parse(import.meta.env.QRED_REGISTRY_INDEX);

function RegistryIndex() {
  return <details>
    <summary>Offline registry index</summary>
    <p>The index lists the {index.sources.length} sources in this copy, what each covers and the SHA-256 of each file.
      Personal keys and saved cheqd records stay separate.</p>
    <p>Release commit<br /><code>{index.commit}</code></p>
    <button type="button" onClick={() => downloadJson("qred-registry.json", index)}>Save registry index</button>
    <p>To check the index or app independently, use the signature from the matching
      {" "}<a href="https://github.com/greyphilosophy/QRed/blob/main/docs/DEPLOYMENT.md#verify-an-offline-release"
        target="_blank" rel="noopener noreferrer">signed release</a>. A file hash alone cannot identify the publisher.</p>
  </details>;
}

export function OfflineSources() {
  return <section aria-label="Offline sources">
    <h2>Offline sources</h2>
    <p>These checks use the copy in this app. Dates are in UTC. The linked files may be newer than your offline copy.</p>
    <div className="qred-about-details">
      <RegistryAudit index={index} />
      <RegistryIndex />
      <StatusSources />
      <Source title="Offline issuer list for mobile licenses" links={[
        ["/registry/universal-verify/trust-list.json", "Issuer list (JSON)"],
        ["/registry/universal-verify/release.json", "Release and digest"],
        ["/registry/universal-verify/LICENSE.txt", "License"],
        ["https://github.com/universal-verify/trust-list", "Publisher on GitHub"],
      ]}>
        <p>QRed uses selected authorities in this list for supported US mobile driver’s licenses. It checks signatures on this device without contacting the publisher.</p>
        <MobileTrustInfo provider="Universal Verify" release={trustRelease} />
      </Source>
      <Source title="State and territory sources for mobile licenses" links={[
        ["/registry/state-mdl/authorities.json", "State records and digests"],
        ...stateAuthorities.map(state => [state.source, state.issuer]),
      ]}>
        <p>QRed also checks certificates published directly by the issuing jurisdictions. A certificate present in both sources counts once. Illinois and Montana certificate updates are reviewed manually.</p>
        {stateAuthorities.map(state =>
          <MobileTrustInfo key={state.sha256} provider={state.issuer} release={state} />)}
      </Source>
      <RevocationLists />
      <Source title="SMART Health Card issuers" links={[
        ["/registry/vci/vci_snapshot.json", "Signed list"],
        ["/registry/vci/vci_snapshot.sig", "Signature"],
        ["/registry/vci/vci_snapshot.crt", "Signing certificate"],
        ["/registry/vci/release.json", "Release and digest"],
        ["https://github.com/the-commons-project/vci-directory", "VCI Directory"],
        ["https://creativecommons.org/licenses/by/4.0/", "CC BY 4.0"],
      ]}>
        <p><strong>VCI Directory · The Commons Project</strong></p>
        <p>QRed first checks the issuer address and key against the signed directory. Some entries are older than the list. If a key is missing, QRed may offer to request public keys from the listed issuer with your permission. Your health card stays on this device.</p>
        <DirectoryDates release={vci} />
      </Source>
      <Source title="Organization domains" links={[
        ["/registry/ror/domains.json", "Domain names and organizations"],
        ["/registry/ror/release.json", "Release and digest"],
        ["https://zenodo.org/records/" + ror.record, "ROR source on Zenodo (CC0)"],
      ]}>
        <p><strong>Research Organization Registry (ROR) v{ror.version}</strong></p>
        <p>QRed shows an organization only when the exact domain matches a single active record. A match cannot establish employment, identity or permission to issue a document.</p>
        <DirectoryDates release={ror} />
      </Source>
      <Source title="US bank websites" links={[
        ["/registry/fdic/domains.json", "Websites and banks"],
        ["/registry/fdic/release.json", "Release and digest"],
        ["https://api.fdic.gov/banks/docs", "FDIC BankFind API"],
      ]}>
        <p><strong>FDIC BankFind Suite</strong></p>
        <p>QRed shows the bank that reported the exact website host. A listing does not verify a bank account, identify a signer or confirm that a bank issued a document. The FDIC certificate number identifies the institution in BankFind.</p>
        <DirectoryDates release={fdic} />
      </Source>
      <Source title="US government domains" links={[
        ["/registry/dotgov/domains.json", "Domain names and organizations"],
        ["/registry/dotgov/release.json", "Release and digest"],
        ["https://github.com/cisagov/dotgov-data/tree/" + domains.commit, "CISA source (CC0)"],
      ]}>
        <p><strong>CISA .gov registry</strong></p>
        <p>QRed keeps only domains and registrant names. Many agencies can use the same domain. A directory entry cannot establish who signed a document or whether they had permission.</p>
        <DirectoryDates release={domains} />
      </Source>
    </div>
  </section>;
}

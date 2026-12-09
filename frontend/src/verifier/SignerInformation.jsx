import { IDENTITY_PROVIDERS } from "../authProviders.js";
import "./signerInformation.css";

export function signerInformation(results = []) {
  const groups = new Map();
  let pageCount = 0;
  for (const result of results) {
    if (result.status !== "VALID" || result.signature_valid !== true) continue;
    const identity = result.identity_authenticated === true ? result.identity : null;
    const timestamp = result.metadata_authenticated === true ? result.timestamp : null;
    const scope = JSON.stringify([result.document_root, result.key_id, timestamp, identity]);
    if (!groups.has(scope)) groups.set(scope, { identity, timestamp, keyId: result.key_id, pages: [] });
    groups.get(scope).pages.push(result.page_number);
    pageCount++;
  }
  return { groups: [...groups.values()], scope: JSON.stringify([...groups.keys()].sort()), pageCount };
}

const sealTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Signer({ group: { identity, timestamp, keyId, pages }, multiple }) {
  const provider = identity && IDENTITY_PROVIDERS[identity.provider]?.label;
  return <div className="signer-entry">
    {multiple && pages.every(Number.isInteger) && <strong>Page{pages.length === 1 ? "" : "s"} {pages.join(", ")}</strong>}
    {identity && provider ? <>
      <div className="signer-name"><bdi>{identity.name}</bdi></div>
      <div><bdi>{identity.email}</bdi></div>
      <p>Account authenticated through {provider}. {identity.name_source === identity.provider
        ? "Name from the " + provider + " profile." : "The name is self-declared."}</p>
      {identity.provider !== "google" && <p className="photo-note">QRed did not separately verify control of this mailbox.</p>}
    </> : <>
      <div className="signer-name">Signing key ID{keyId && <> · <code>{keyId}</code></>}</div>
      <p>This key alone cannot identify a person. Confirm who supplied the public key through a trusted channel.</p>
    </>}
    {timestamp && <p className="photo-note">Sealed <time dateTime={timestamp}>{sealTime.format(new Date(timestamp))}</time>
      {identity ? " (QRed server clock)" : " (signer’s clock)"}</p>}
  </div>;
}

export function SignerInformation({ info, headingRef, onContinue }) {
  if (!info.pageCount) return null;
  return <section className="signer-information" aria-label="Signer information" data-page-count={info.pageCount}>
    <h3 ref={headingRef} tabIndex={-1}>Signer information</h3>
    {onContinue && <p>Check who sealed the document before reviewing {info.pageCount} authenticated page{info.pageCount === 1 ? "" : "s"}.</p>}
    {info.groups.map((group, index) => <Signer key={index} group={group} multiple={info.groups.length > 1} />)}
    {onContinue && <button type="button" onClick={onContinue}>Continue to page review</button>}
  </section>;
}

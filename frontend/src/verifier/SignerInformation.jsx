import { TestWarning } from "./ReviewReport.jsx";
import { useId, useMemo, useState } from "react";
import { CheqdEvidence } from "../external/CheqdSources.jsx";
import { ExternalLookup } from "../external/ExternalLookup.jsx";
import { lookupTarget, nativeVerificationKey } from "../external/nativeKey.js";
import { mrmProfile } from "../signatureProfile.js";
import { restricted } from "../restricted/profile.js";
import { RememberKey } from "../personal/RememberedKeys.jsx";
import { DomainContext } from "../registry/DomainContext.jsx";
import { IDENTITY_PROVIDERS } from "../authProviders.js";
import "./signerInformation.css";

function signerInformation(results) {
  const groups = new Map();
  let pageCount = 0;
  for (const result of results) {
    if (result.status !== "VALID" || result.signature_valid !== true) continue;
    const identity = result.identity_authenticated === true ? result.identity : null;
    const issuer = identity && result.metadata_authenticated === true ? result.account_issuer : null;
    const timestamp = result.metadata_authenticated === true ? result.timestamp : null;
    const document = result.document_root ?? (identity ? result.record_id : null);
    const wallet = result.version === "B" && result.metadata_authenticated ? result.wallet_address : null;
    const chainId = wallet ? result.chain_id : null;
    const source = result.externalSource;
    const key = result[nativeVerificationKey];
    const scope = JSON.stringify([document, result.algorithm, result.key_id, timestamp, identity, issuer, source, key, wallet, chainId]);
    if (!groups.has(scope)) groups.set(scope, { scope, identity, issuer, source, key, wallet, chainId, timestamp, algorithm: result.algorithm, keyId: result.key_id, pages: [] });
    groups.get(scope).pages.push(result.page_number);
    pageCount++;
  }
  return { testSigner: results.some(r => r.testSigner && r.status === "VALID"), groups: [...groups.values()], scope: JSON.stringify([...groups.keys()].sort()), pageCount };
}

export function useSignerReview(results, onExternalKeys) {
  const info = useMemo(() => signerInformation(results), [results]);
  const [answers, setAnswers] = useState(() => new Map());
  function answer(scope, value) {
    setAnswers(previous => new Map(previous).set(scope, value));
  }
  const concern = info.groups.some(group => needsConfirmation(answers.get(group.scope)));
  const saved = info.groups.some(group => group.key?.remembered);
  const recheck = saved && onExternalKeys && lookupTarget(results, { recheck: true });
  return { ...info, answers, answer, concern, saved, wallet: info.groups.some(group => group.wallet), recheck, onExternalKeys, external: info.groups.some(group => group.source) };
}

function needsConfirmation(answer) {
  return answer === "no" || answer === "unsure";
}

const sealTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Account({ identity, issuer, provider, answer, onAnswer }) {
  const addressId = useId();
  return <>
    <div className="signer-email"><bdi dir="ltr" id={addressId}>{identity.email}</bdi></div>
    <div>{identity.name_source === identity.provider ? "Profile name" : "Self-declared name"} · <bdi>{identity.name}</bdi></div>
    <p className="photo-note">Account authenticated through {provider}. People can choose their own display name.</p>
    {restricted && <p className="photo-note">This browser verified the account signature. The original signing service is outside this evaluation.</p>}
    {identity.provider !== "google" && <p className="photo-note">QRed did not separately verify control of this mailbox.</p>}
    {issuer?.id === "https://qred.org" && identity.provider === "google" && identity.name_source === "google" &&
      <DomainContext email={identity.email} />}
    <fieldset className="signer-recognition" aria-describedby={addressId}>
      <legend>Do you recognize this email address?</legend>
      <div>{[["yes", "Yes"], ["no", "No"], ["unsure", "Not sure"]].map(([value, label]) =>
        <label key={value}><input type="radio" name={addressId} value={value} checked={answer === value}
          onChange={() => onAnswer(value)} />{label}</label>)}</div>
    </fieldset>
    {needsConfirmation(answer) && <p className="signer-warning" role="alert">
      Confirm the address with the signer using trusted contact details before relying on this document.
    </p>}
  </>;
}

function Signer({ group: { identity, issuer, source, key, wallet, chainId, timestamp, algorithm, keyId, pages }, multiple, answer, onAnswer }) {
  const provider = identity && IDENTITY_PROVIDERS[identity.provider]?.label;
  return <div className="signer-entry">
    {multiple && pages.every(Number.isInteger) && <strong>Page{pages.length === 1 ? "" : "s"} {pages.join(", ")}</strong>}
    {issuer && <p className="photo-note">Account attestation signed by <strong>{issuer.organization}</strong> ({issuer.domain}).</p>}
    {wallet ? <>
      <div className="signer-name">Ethereum signing address<br /><code dir="ltr">{wallet}</code></div>
      <p className="photo-note">Ethereum EIP-712 signature verified offline · Chain ID {chainId}</p>
      <p className="signer-warning"><strong>Wallet owner unconfirmed.</strong> Compare the entire address with one you obtained independently from the issuer. A different wallet can sign a replacement document. QRed checks the signing key only and cannot confirm identity or signing authority.</p>
    </> : identity?.email && provider
      ? <Account identity={identity} issuer={issuer} provider={provider} answer={answer} onAnswer={onAnswer} /> : <>
      <div className="signer-name">Signing key ID{keyId && <> · <code>{keyId}</code></>}</div>
      {algorithm && <div className="photo-note">Signature algorithm · {algorithm}</div>}
      {mrmProfile(algorithm) && <p className="signer-warning">
        Experimental message recovery. Use test documents only. This format has no NIST approval.
      </p>}
      {key?.remembered ? <p>Signature verified with a key remembered in this browser. Check the label with the signer. Current ownership and authority are unconfirmed.</p> : source ? <>
        {source.account ? <>
          <p>Signature matches a key listed by <strong>{source.provider} <bdi dir="ltr">@{source.account}</bdi></strong>.</p>
          <div className="photo-note">Key source · <bdi>{source.host}</bdi></div>
        </> : <>
          {source.savedAt ? <p>Signature matches a saved cheqd key from {new Date(source.savedAt).toLocaleString()}. Current publication is unknown.</p>
            : <p>Signature matches a key from <strong>{source.provider} · <bdi>{source.host}</bdi></strong>.</p>}
          <div className="photo-note"><bdi>{source.id}</bdi></div>
          <DomainContext source={source} />
          <CheqdEvidence source={source} />
        </>}
        <p className="signer-warning"><strong>Signer identity unconfirmed.</strong>{" "}
          {source.account
            ? "Check the account independently. A key listing cannot prove who signed or whether they may issue this document."
            : "Check this identifier with the issuer through a trusted channel."}</p>
      </> : <p>This key alone cannot identify a person. Confirm who supplied the public key through a trusted channel.</p>}
      {!restricted && key && <RememberKey publicKey={key.publicKey} savedOnly={key.remembered} source={source} />}
    </>}
    {timestamp && <p className="photo-note">Sealed <time dateTime={timestamp}>{sealTime.format(new Date(timestamp))}</time>
      {identity ? " (attestation server clock)" : " (signer’s clock)"}</p>}
  </div>;
}

export function SignerInformation({ info, headingRef, onContinue }) {
  if (!info.pageCount) return null;
  return <section className="signer-information" aria-label="Signer information" data-page-count={info.pageCount}>
    <h3 ref={headingRef} tabIndex={-1}>Signer information</h3>
    <TestWarning test={info.testSigner} />
    {onContinue && !info.groups.some(group => group.identity) && <p>Check who sealed the document before reviewing {info.pageCount} authenticated page{info.pageCount === 1 ? "" : "s"}.</p>}
    {info.groups.map(group => <Signer key={group.scope} group={group} multiple={info.groups.length > 1}
      answer={info.answers.get(group.scope)} onAnswer={value => info.answer(group.scope, value)} />)}
    {info.recheck && <details key={info.recheck.scope}>
      <summary>Recheck key online</summary>
      <ExternalLookup plan={info.recheck.plan} algorithm={info.recheck.reference.algorithm} onKeys={info.onExternalKeys} />
    </details>}
    {onContinue && <button type="button" onClick={onContinue}>Continue to page review</button>}
  </section>;
}

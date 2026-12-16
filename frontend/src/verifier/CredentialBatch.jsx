import { useEffect, useState } from "react";
import { isHealthCardScan } from "../qr/qrPayload.js";
import { useBirthCredential } from "../vc/useBirthCredential.js";
import { BirthCredential } from "../vc/BirthCredential.jsx";
import { useHealthCard } from "../shc/useHealthCard.js";
import { HealthCardResult } from "../shc/HealthCardResult.jsx";

function Entry({ entry, selected, active, source, onFinish }) {
  const { credential, checkCredential } = useBirthCredential();
  const { healthCard, checkHealthCard } = useHealthCard();
  const health = isHealthCardScan(entry.text);
  useEffect(() => {
    if (!selected || credential || healthCard) return;
    if (health) checkHealthCard({ codes: entry.text });
    else checkCredential(entry.text);
  }, [selected, entry, credential, healthCard, health, checkCredential, checkHealthCard]);
  if (!credential && !healthCard) return null;
  return <div hidden={!selected}>
    {health ? <HealthCardResult source={source} check={healthCard} active={active && selected} /> :
      <BirthCredential active={active && selected} credential={credential} onFinish={onFinish}
        source={source} selected={selected} />}
  </div>;
}

export function CredentialBatch({ batch: { entries, file, photo, pageCount, hiddenTextPages, uncheckedTextPages }, active, onFinish }) {
  const [index, setIndex] = useState(0);
  const multiple = entries.length > 1;
  const number = entries[index].number;
  return <>
    {(multiple || pageCount > 1) && <nav className="credential-navigation" aria-label="Independent credentials">
      <strong aria-live="polite">Credential {index + 1} of {entries.length}{file && ` · PDF page ${number} of ${pageCount}`}</strong>
      {multiple && <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>Previous credential</button>}
      {multiple && <button type="button" disabled={index === entries.length - 1} onClick={() => setIndex(index + 1)}>Next credential</button>}
    </nav>}
    {(multiple || pageCount > 1) && <p className="photo-note">Each result covers one credential. Other pages and codes are checked separately.</p>}
    {entries.map((entry, i) => <Entry key={i} entry={entry} selected={index === i} active={active}
      source={{ file, photo, number: entry.number, index: i + 1, count: entries.length, pageCount,
        invisibleText: file && !uncheckedTextPages?.includes(entry.number) ? Boolean(hiddenTextPages?.includes(entry.number)) : undefined }}
      onFinish={multiple ? undefined : onFinish} />)}
    {multiple && <div className="verification-actions">
      {index + 1 < entries.length
        ? <button type="button" onClick={() => setIndex(index + 1)}>Continue to credential {index + 2} of {entries.length}</button>
        : <button type="button" onClick={onFinish}>Check another document</button>}
    </div>}
  </>;
}

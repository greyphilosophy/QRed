import { useEffect, useRef, useState } from "react";
import { ImageZoom } from "../verifier/ImageZoom.jsx";
import { createPhotoOcrReader, openPagePhoto } from "../verifier/photoOcr.js";
import { dateBox, drawDateCrop, readBirthDate } from "./birthDateReading.js";
import "./birthDateCheck.css";

export default function BirthDateCheck({ frame, date }) {
  const [open, setOpen] = useState(false);
  return <div className="birth-check">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "Close date check" : "Check printed birth date"}
    </button>
    {open && <DatePhoto frame={frame} date={date} />}
  </div>;
}

function DatePhoto({ frame, date }) {
  const [photo, setPhoto] = useState(null), [loaded, setLoaded] = useState(null);
  const picker = useRef(null);
  const file = photo || frame;
  useEffect(() => {
    if (!file) return;
    let closed = false, page;
    const release = () => { if (page) page.width = page.height = 0; };
    openPagePhoto(file).then(image => {
      page = image;
      if (closed) release();
      else setLoaded({ file, page });
    }, () => { if (!closed) setLoaded({ file, page: null }); });
    return () => { closed = true; release(); };
  }, [file]);
  return <>
    <p>This checks only a printed date in YYYY-MM-DD format. Confirm it against the original paper.</p>
    <input ref={picker} type="file" hidden aria-label="Certificate photo" accept="image/jpeg,image/png,image/webp"
      onChange={event => {
        const next = event.target.files?.[0];
        if (next) { setLoaded(null); setPhoto(next); }
        event.target.value = "";
      }} />
    <button type="button" onClick={() => picker.current.click()}>
      {file ? "Choose another photo" : "Choose a certificate photo"}
    </button>
    {photo && <p>This separate photo has no verified link to the barcode.</p>}
    {file && (loaded?.file !== file ? <p role="status">Opening photo…</p> : !loaded.page
      ? <p role="alert">Choose a JPEG, PNG or WebP photo up to 30 MB and 60 megapixels.</p>
      : <DateSelection page={loaded.page} date={date} />)}
  </>;
}

const clamp = (value, size) => Math.max(0, Math.min(size, Math.round(value)));
const percent = (value, size) => (100 * value / size) + "%";

function DateSelection({ page, date }) {
  const display = useRef(null), preview = useRef(null);
  const [zoom, setZoom] = useState(1), [cursor, setCursor] = useState(null);
  const [anchor, setAnchor] = useState(null), [box, setBox] = useState(null);
  const [checking, setChecking] = useState(false), [invalid, setInvalid] = useState(false);
  const { width, height } = page;
  useEffect(() => {
    display.current.appendChild(page);
    return () => page.remove();
  }, [page]);
  useEffect(() => {
    if (box) drawDateCrop(preview.current, page, box);
  }, [page, box]);
  function choose(point) {
    setChecking(false);
    const area = anchor && dateBox(anchor, point);
    setInvalid(Boolean(anchor && !area));
    setBox(area);
    setAnchor(anchor ? null : point);
  }
  function tap(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!event.detail) return choose(cursor || { x: Math.round(width / 2), y: Math.round(height / 2) });
    setCursor(null);
    choose({ x: clamp((event.clientX - rect.left) * width / rect.width, width),
      y: clamp((event.clientY - rect.top) * height / rect.height, height) });
  }
  function move(event) {
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy) return;
    event.preventDefault();
    const step = event.shiftKey ? Math.ceil(Math.max(width, height) / 40) : 1;
    setCursor({ x: clamp((cursor?.x ?? width / 2) + dx * step, width),
      y: clamp((cursor?.y ?? height / 2) + dy * step, height) });
  }
  return <>
    <p>Tap two opposite corners around the date, leaving a little space.</p>
    <ImageZoom value={zoom} onChange={setZoom} label="Birth date photo zoom" />
    <div className="birth-scroll">
      <button type="button" className="birth-page" style={{ width: zoom * 100 + "%" }}
        aria-label="Mark a date corner. Use arrow keys to move, Shift for larger steps and Enter to select."
        onClick={tap} onKeyDown={move}>
        <span ref={display} />
        {[anchor, cursor].map((point, index) => point && <span key={index} className="birth-dot"
          style={{ left: percent(point.x, width), top: percent(point.y, height) }} />)}
        {box && <span className="birth-box" style={{ left: percent(box.x, width), top: percent(box.y, height),
          width: percent(box.width, width), height: percent(box.height, height) }} />}
      </button>
    </div>
    <div role="status">{invalid ? "Select a wider area around the whole date."
      : anchor ? "Now tap the opposite corner." : ""}</div>
    {box && <>
      <canvas className="birth-preview" ref={preview} aria-label="Selected date area" />
      {checking ? <Readings page={page} box={box} date={date} />
        : <button type="button" onClick={() => setChecking(true)}>Read selected date</button>}
    </>}
  </>;
}

function Readings({ page, box, date }) {
  const [results, setResults] = useState(null);
  useEffect(() => {
    const reader = createPhotoOcrReader(), controller = new AbortController();
    const stop = () => {
      if (!controller.signal.aborted) { controller.abort(); reader.dispose(); }
    };
    const timer = setTimeout(() => { setResults([]); stop(); }, 30000);
    readBirthDate(reader, page, box, controller.signal).then(
      found => { if (!controller.signal.aborted) setResults(found); },
      () => { if (!controller.signal.aborted) setResults([]); },
    ).finally(() => { clearTimeout(timer); stop(); });
    return () => { clearTimeout(timer); stop(); };
  }, [page, box]);
  if (!results) return <p role="status">Reading this area at two sizes…</p>;
  if (!results.length) return <p role="alert">Could not read the selection. Compare the date by eye or select the area again.</p>;
  const readings = results.filter(Boolean);
  const summary = readings.length > 1 ? "The readings disagree. Check the printed date by eye."
    : results.includes(null) ? "A reading was unclear. Check the printed date by eye."
      : readings[0] === date ? "Both readings match the barcode date. Confirm the print by eye."
        : "The readings differ from the barcode. Check the highlighted digits.";
  return <div className="birth-result" role="status">
    <p><strong>{summary}</strong></p>
    <div>Barcode <DateDigits text={date} others={readings} /></div>
    {readings.map(text => <div key={text}>Photo <DateDigits text={text} others={[date]} /></div>)}
  </div>;
}

function DateDigits({ text, others }) {
  return <span>{Array.from(text, (digit, index) => others.some(other => other[index] !== digit)
    ? <mark key={index}>{digit}</mark> : digit)}</span>;
}

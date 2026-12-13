import { useEffect, useId, useRef, useState } from "react";
import { loadPdfTools } from "./pdf/loadPdfTools.js";
import { planFooterLayout } from "./pdf/qrLayout.js";
import { DEFAULT_WATERMARK_MARGIN_POINTS } from "./qr/watermarkLayout.js";
import { isManualLayout, layoutFor, manualPlacement } from "./pdf/pageLayouts.js";
import "./sealPageEditor.css";

const layouts = {
  watermark: "Auto-positioned watermark",
  pale: "Place a pale watermark",
  visible: "Place a visible QR",
  "seal-sheets": "Separate seal pages",
  "legal-footer": "Footer on larger paper",
  "shrink-footer": "Footer with smaller content",
};
const descriptions = {
  watermark: "QRed finds a position on this page. If the watermark fails, you can choose another layout.",
  "watermark-sheets": "QRed places watermarks where possible and adds seal pages as needed.",
  automatic: "QRed adds a footer if the watermark fails. The page or its contents may change size.",
  "seal-sheets": "This page stays unmarked. QRed appends seal pages for the whole document.",
  "legal-footer": "QRed adds three inches below the page. Print on larger paper at actual size.",
  "shrink-footer": "QRed shrinks the content to make room for seals on the same paper.",
  pale: "Place one pale QR over the page. Dense text or graphics can prevent a readable seal.",
  visible: "Place one dark QR in a blank area. QRed checks for existing content before printing the seal.",
};

const inches = points => Number((points / 72).toFixed(2));
const percent = (points, edge) => (100 * points / edge) + "%";
const clamp = (value, max) => Math.min(Math.max(value, 0), max);

function usePreview(file) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      const { openEditorPreview } = await loadPdfTools();
      if (signal.aborted) return;
      const preview = await openEditorPreview(file, { signal });
      if (!signal.aborted) setResult({ file, preview });
    }
    open().catch(() => {
      if (!signal.aborted) setResult({ file, failed: true });
    });
    return () => controller.abort();
  }, [file]);
  return result?.file === file ? result : null;
}

function useRaster(preview, pageNumber, thumbnail = false) {
  const canvas = useRef(null);
  const [page, setPage] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    preview.render(pageNumber, canvas.current, { thumbnail, signal }).then(value => {
      if (!signal.aborted) setPage(value);
    }).catch(() => {
      if (!signal.aborted) setPage({ failed: true });
    });
    return () => controller.abort();
  }, [preview, pageNumber, thumbnail]);
  return { canvas, page };
}

function Thumbnail({ preview, number, active, select, problem, choice }) {
  const { canvas, page } = useRaster(preview, number, true);
  const status = problem ? ", failed last attempt" : choice ? ", custom layout" : "";
  return <button type="button" aria-current={active ? "page" : undefined} aria-label={`Page ${number}${status}`}
    className="page-editor-thumb" onClick={() => select(number)}>
    <canvas ref={canvas} hidden={!page || page.failed} aria-hidden="true" />
    <span>{number}{problem ? <b>!</b> : choice ? " •" : ""}</span>
  </button>;
}

function PageStrip({ preview, number, select, choices, problems }) {
  const count = preview.pageCount;
  const start = Math.max(1, Math.min(number - 1, count - 2));
  return <nav aria-label="Choose a page" className="page-editor-strip">
    <button type="button" disabled={number === 1} aria-label="Previous page" onClick={() => select(number - 1)}>‹</button>
    {Array.from({ length: Math.min(3, count) }, (_, index) => start + index).map(n =>
      <Thumbnail key={n} preview={preview} number={n} active={n === number} select={select}
        problem={problems.some(p => p.pageNumber === n)} choice={choices[n]} />)}
    <button type="button" disabled={number === count} aria-label="Next page" onClick={() => select(number + 1)}>›</button>
  </nav>;
}

// A sample pattern gives the printed footprint without encoding any PDF content.
function sampleModules() {
  let path = "", seed = 371;
  for (let y = 4; y < 49; y++) for (let x = 4; x < 49; x++) {
    if ((y < 12 && (x < 12 || x >= 41)) || (x < 12 && y >= 41)) continue;
    seed = (seed * 16807) % 2147483647;
    if (seed % 2) path += `M${x} ${y}h1v1h-1z`;
  }
  return path;
}
const samplePath = sampleModules();

function SampleSeal() {
  return <svg viewBox="0 0 53 53" preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true" fill="currentColor">
    <path d={samplePath} />
    {[ [4, 4], [42, 4], [4, 42] ].map(([x, y]) => <path key={x + "-" + y} fillRule="evenodd"
      d={`M${x} ${y}h7v7h-7z m1 1h5v5h-5z m1 1h3v3h-3z`} />)}
  </svg>;
}

function placement(box, page) {
  return { left: percent(box.x, page.width), top: percent(box.y, page.height),
    width: percent(box.size, page.width), height: percent(box.size, page.height) };
}

function constrain({ x, y, size }, { width, height }) {
  size = Math.min(width, height, Math.max(36, size));
  return { x: clamp(x, width - size), y: clamp(y, height - size), size };
}

function startingBox(page, mode) {
  const { width, height } = page;
  const pale = mode === "pale";
  const size = Math.floor(Math.min(width * .85, height * .85, pale ? 280 : 198));
  return constrain({ x: Math.floor(pale ? (width - size) / 2 : width - size - 24),
    y: Math.floor(pale ? (height - size) / 2 : height - size - 24), size }, page);
}

function MovableSeal({ page, choice, change }) {
  const drag = useRef(null);
  const { box, mode } = choice;
  function move(dx, dy, resize, initial = box) {
    const { x, y, size } = initial;
    const next = resize
      ? { x, y, size: Math.min(page.width - x, page.height - y, size + (Math.abs(dx) > Math.abs(dy) ? dx : dy)) }
      : { x: x + dx, y: y + dy, size };
    change({ mode, box: constrain(next, page) });
  }
  function start(e) {
    if (e.button !== 0 || drag.current) return;
    const rect = e.currentTarget.parentElement.getBoundingClientRect();
    drag.current = { box, x: e.clientX, y: e.clientY, rect, resize: e.target.dataset.resize !== undefined, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function update(e) {
    const from = drag.current;
    if (!from || from.id !== e.pointerId) return;
    move(Math.round((e.clientX - from.x) * page.width / from.rect.width),
      Math.round((e.clientY - from.y) * page.height / from.rect.height), from.resize, from.box);
  }
  function key(e) {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!delta) return;
    e.preventDefault();
    move(...delta, e.shiftKey);
  }
  return <button type="button" className={`page-editor-seal ${mode}`} style={placement(box, page)}
    aria-label="Move seal with arrow keys, resize with Shift and arrow keys" onKeyDown={key}
    onPointerDown={start} onPointerMove={update} onLostPointerCapture={() => { drag.current = null; }}>
    <SampleSeal /><span data-resize="" aria-hidden="true" />
  </button>;
}

function Coordinate({ title, min = 0, max, value, onChange }) {
  const id = useId();
  const [draft, setDraft] = useState(null);
  const invalid = draft !== null && (draft === "" || Number(draft) < min || Number(draft) > max);
  return <div>
    <label htmlFor={id}>{title} (pt)</label>
    <input id={id} type="number" inputMode="decimal" min={min} max={max}
      step="any" aria-invalid={invalid} aria-describedby={invalid ? id + "-error" : undefined}
      value={draft ?? Number(value.toFixed(2))}
      onChange={event => {
        const input = event.target;
        setDraft(input.value);
        if (input.value && input.validity.valid) onChange(input.valueAsNumber);
      }}
      onBlur={() => setDraft(null)} />
    {invalid && <small role="alert" id={id + "-error"}>Use {min}–{Math.max(min, Math.floor(max))} pt</small>}
  </div>;
}

function Geometry({ page, choice, change }) {
  const { box } = choice;
  const max = Math.min(page.width - box.x, page.height - box.y);
  const edit = name => value => change({ ...choice, box: { ...box, [name]: value } });
  return <div className="page-editor-coordinates">
    <Coordinate title="Left" value={box.x} max={page.width - box.size} onChange={edit("x")} />
    <Coordinate title="Top" value={box.y} max={page.height - box.size} onChange={edit("y")} />
    <Coordinate title="Size" value={box.size} min={Math.min(36, max)} max={max} onChange={edit("size")} />
  </div>;
}

function estimate(page, mode, number) {
  const legal = mode === "legal-footer";
  if (!legal && mode !== "shrink-footer") return page;
  try {
    const strip = planFooterLayout(page.width, 1, { legal, navigation: number === 1 });
    const height = legal ? page.height + strip.footerHeight : page.height;
    if (strip.footerHeight >= height || strip.qrSize <= 0) return { ...page, tooSmall: true };
    return { ...page, height, scale: (height - strip.footerHeight) / page.height, strip };
  } catch {
    return { ...page, tooSmall: true };
  }
}

function EstimateMarks({ paper, mode }) {
  const { width, height, strip } = paper;
  if (strip) {
    const { footerMargin, qrSize: size, qrOffsetX = 10, qrOffsetY = 10, entry } = strip;
    const main = { x: footerMargin + qrOffsetX, y: height - (footerMargin + qrOffsetY + size), size };
    return <>
      <span className="page-editor-seal" style={placement(main, paper)}><SampleSeal /></span>
      {entry && <span className="page-editor-seal" style={placement({
        x: entry.x, y: height - entry.y - entry.height, size: entry.width,
      }, paper)}><SampleSeal /></span>}
    </>;
  }
  if (mode === "seal-sheets" || paper.tooSmall) return null;
  const margin = Math.min(DEFAULT_WATERMARK_MARGIN_POINTS, width / 4, height / 4);
  return <span className="page-editor-seal pale" style={{ inset: percent(margin, height) + " " + percent(margin, width) }}>
    <SampleSeal />
  </span>;
}

function PageLayout({ preview, number, defaultLayout, choice, change, manualLimit }) {
  const { canvas, page } = useRaster(preview, number);
  const [suggestion, setSuggestion] = useState(0);
  const ready = page && !page.failed;
  const mode = choice?.mode ?? defaultLayout;
  const paper = ready && estimate(page, mode, number);
  const manual = isManualLayout(mode);
  const canPlace = ready && !manualLimit;
  const suggested = canPlace && !manual && !paper.strip && page.suggestions[suggestion];
  const caption = !manual ? "Estimated layout" : canPlace ? "Sample QR" : "Original page";
  const selectMode = value => {
    if (!value) return change(null);
    if (!isManualLayout(value)) return change({ mode: value });
    if (canPlace) change({ mode: value, box: choice?.box ?? startingBox(page, value) });
  };
  const defaultTitle = { "watermark-sheets": "Watermarks", automatic: "Watermarks or footer" }[defaultLayout] ?? layouts[defaultLayout];
  return <div className="page-editor-layout">
    <div className="page-editor-desk">
      <div className="page-editor-paper" hidden={!ready}
        style={ready ? { aspectRatio: paper.width / paper.height, maxWidth: 470 * paper.width / paper.height } : {}}>
        <canvas ref={canvas} role="img" aria-label={`Original page ${number}`}
          style={ready ? { width: percent(paper.scale ?? 1, 1), height: percent(page.height * (paper.scale ?? 1), paper.height) } : {}} />
        {ready && !manual && <EstimateMarks paper={paper} mode={mode} />}
        {canPlace && manual && <MovableSeal page={page} choice={choice} change={change} />}
        {suggested && <span className="page-editor-box" style={placement(suggested, paper)} />}
      </div>
      {!page && <p role="status">Loading page {number}…</p>}
      {page?.failed && <p role="alert">Page preview unavailable. Choose an automatic layout or separate seal pages.</p>}
      {ready && <p>{inches(paper.width)} × {inches(paper.height)} in · {caption}</p>}
    </div>
    <div className="page-editor-options">
      <label>Seal on this page
        <select value={choice?.mode ?? ""} onChange={event => selectMode(event.target.value)}>
          <option value="">Default · {defaultTitle}</option>
          {Object.entries(layouts).map(([value, title]) => <option key={value} value={value}
            disabled={isManualLayout(value) && !canPlace}>{title}</option>)}
        </select>
      </label>
      {manualLimit && <p>{manualLimit}</p>}
      {(!manualLimit || !manual) && <p>{descriptions[mode]}</p>}
      {suggested && <div className="page-editor-suggestion">
        <strong>Possible QR box · {inches(suggested.size)} in</strong>
        <div>
          <button type="button" className="seal-secondary-action" onClick={() => change({ mode: "visible", box: suggested })}>Use box</button>
          <button type="button" className="seal-inline-action" onClick={() => setSuggestion(value => value + 1)}>Ignore</button>
        </div>
      </div>}
      {manual && canPlace && <>
        <p>Drag to move, pull the corner to resize, or set the position in points (72 per inch).</p>
        <Geometry choice={choice} change={change} page={page} />
        <p>Seal size · {inches(choice.box.size)} in square</p>
        {number === 1 && <p>Leave room for a small qred.org verification instruction on the first page.</p>}
      </>}
      {paper?.tooSmall && <p role="alert">A footer may not fit. Try separate seal pages.</p>}
      <p className="page-editor-hint">QRed signs the whole page. The actual codes may differ from these samples.</p>
    </div>
  </div>;
}

export function SealPageEditor({ file, defaultLayout, version, choices, onChange, problems = [], onDone, onCancel, retrying, retryLabel }) {
  const id = useId();
  const panel = useRef(null);
  const { preview, failed } = usePreview(file) ?? {};
  const { reason: manualLimit, conflicts } = manualPlacement(version, choices);
  const [number, select] = useState(conflicts[0] ?? problems[0]?.pageNumber ?? 1);
  const issue = problems.findIndex(p => p.pageNumber === number);
  const nextProblem = problems[issue + 1] ?? problems[0];
  const overrides = Object.keys(choices);
  const flatten = overrides.some(key => layoutFor(key, defaultLayout, choices).footer) ||
    (overrides.length < preview?.pageCount && layoutFor(1, defaultLayout).footer);
  useEffect(() => {
    panel.current.focus({ preventScroll: true });
    panel.current.scrollIntoView?.({ block: "start", inline: "nearest" });
  }, []);
  function change(choice) {
    const draft = { ...choices };
    if (choice) draft[number] = choice;
    else delete draft[number];
    onChange(draft);
  }
  return <section className="seal-page-editor" aria-labelledby={id} ref={panel} tabIndex={-1}>
    <div className="page-editor-heading">
      <h3 id={id}>Page layouts</h3>
      {preview && <strong aria-live="polite">Page {number} of {preview.pageCount}</strong>}
    </div>
    {!!problems.length && <div className="page-editor-issue">
      <div role="alert">{issue >= 0 ? <><strong>Page {number} failed to seal</strong>
        <p>{problems[issue].reason}</p></> : <strong>Check the flagged pages before retrying.</strong>}</div>
      {nextProblem.pageNumber !== number && <button type="button" className="seal-inline-action"
        onClick={() => select(nextProblem.pageNumber)}>Next problem</button>}
    </div>}
    {failed ? <p role="alert">Unable to open the PDF preview. Close the editor and check the file.</p> :
      !preview ? <p role="status">Opening PDF preview…</p> : <>
        {preview.pageCount > 1 && <PageStrip {...{ preview, number, select, choices, problems }} />}
        {conflicts.length > 0 && <div className="page-editor-issue">
          <p role="alert">Change the manual layout on {conflicts.length === 1 ? "page" : "pages"} {conflicts.join(", ")}.</p>
          {!conflicts.includes(number) && <button type="button" className="seal-inline-action"
            onClick={() => select(conflicts[0])}>Go to page {conflicts[0]}</button>}
        </div>}
        <PageLayout key={number} {...{ preview, number, defaultLayout, change, manualLimit }} choice={choices[number]} />
        {flatten && <p>Footer layouts flatten interactive fields throughout the PDF.</p>}
      </>}
    <div className="page-editor-actions">
      <button type="button" className="seal-secondary-action" onClick={() => onCancel()}>Cancel</button>
      <button type="button" className="seal-primary-action" disabled={!preview || conflicts.length > 0}
        onClick={() => onDone()}>{retrying ? retryLabel || "Retry" : "Apply layouts"}</button>
    </div>
  </section>;
}

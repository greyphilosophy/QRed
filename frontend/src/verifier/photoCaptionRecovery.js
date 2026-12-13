import { captionLineCandidates, isPrintedCaption } from "./photoReading.js";
import { locateNavigationCaption, navigationCaptionRetryScale } from "./photoNavigationCaption.js";
import { OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";

function pageBox({ x0, x1, y0, y1 }, left, top, scale, inverse) {
  const points = [{ x: x0, y: y0 }, { x: x0, y: y1 }, { x: x1, y: y0 }, { x: x1, y: y1 }]
    .map(p => inverse ? inverse.transformPoint(p) : p);
  return {
    x0: left + Math.min(...points.map(p => p.x)) / scale, x1: left + Math.max(...points.map(p => p.x)) / scale,
    y0: top + Math.min(...points.map(p => p.y)) / scale, y1: top + Math.max(...points.map(p => p.y)) / scale,
  };
}

function coversUrl(read, original, roundToSourcePixels = false) {
  if (![read.x0, read.y0, read.x1, read.y1].every(Number.isFinite)) return false;
  const edge = roundToSourcePixels ? Math.round : value => value;
  return edge(read.x0) <= original.x0 && edge(read.y0) <= original.y0 &&
    edge(read.x1) >= original.x1 && edge(read.y1) >= original.y1;
}

export async function recoverPhotoCaptions(canvas, words, codes,
  { pageNumber, prepareImage, signal, recognize, setParameters, restoreParameters }) {
  const navigation = await locateNavigationCaption(canvas, words, codes,
    { pageNumber, prepareImage, signal });
  const candidates = captionLineCandidates(words, codes).filter(line =>
    !navigation || !line.indices.some(i => navigation.line.indices.includes(i)));
  if (navigation) {
    candidates.unshift(navigation.line);
    // The optical link is evidence for a *reviewable* marking even when
    // independent recognition leaves the adjacent URL ambiguous.
    if (!codes.includes(navigation.code)) codes = [...codes, navigation.code];
    const indices = navigation.line.indices;
    if (isPrintedCaption(indices.map(i => words[i])))
      words = words.map((word, i) => indices.includes(i) ? { ...word, navigationCaption: true } : word);
  }
  if (candidates.length) {
    const removed = new Set(), replacements = new Map();
    await setParameters({ tessedit_pageseg_mode: "7" });
    try {
      for (const line of candidates) {
        const left = Math.max(0, Math.floor(line.x0) - 8), top = Math.max(0, Math.floor(line.y0) - 8);
        const width = Math.min(canvas.width - left, Math.ceil(line.x1) - left + 8);
        const height = Math.min(canvas.height - top, Math.ceil(line.y1) - top + 8);
        if (width * height > 250000) continue;
        const detail = document.createElement("canvas");
        let scale = 2;
        detail.width = width * scale; detail.height = height * scale;
        try {
          const context = detail.getContext("2d");
          const draw = () => context.drawImage(canvas, left, top, width, height, 0, 0, detail.width, detail.height);
          draw();
          let caption = await recognize(detail), inverse;
          if (line.tilt && /^Veri[lt]y at qred\.org$/.test(caption.map(w => w.text).join(" "))) {
            context.fillStyle = "white"; context.fillRect(0, 0, detail.width, detail.height);
            context.translate(detail.width / 2, detail.height / 2); context.rotate(-line.tilt);
            context.translate(-detail.width / 2, -detail.height / 2);
            draw();
            caption = await recognize(detail);
            inverse = context.getTransform().inverse();
          }
          const retryScale = line === navigation?.line
            ? navigationCaptionRetryScale(caption, navigation.code, { width, height }) : 0;
          const originalUrl = line.retainUrlBounds && words[line.indices[2]].bbox;
          const fullUrlRead = retryScale === 3 && originalUrl && !inverse && caption[2].text === "qred.org" && caption[2].bbox &&
            coversUrl(pageBox(caption[2].bbox, left, top, scale), originalUrl);
          if (retryScale) {
            scale = retryScale;
            detail.width = width * scale; detail.height = height * scale;
            inverse = undefined;
            draw();
            caption = await recognize(detail);
          }
          if (!isPrintedCaption(caption)) continue;
          const mapped = caption.map(word => ({ ...word, bbox: pageBox(word.bbox, left, top, scale, inverse) }));
          const x0 = Math.min(...mapped.map(w => w.bbox.x0)), x1 = Math.max(...mapped.map(w => w.bbox.x1));
          const replaced = line.indices.filter(i => {
            const center = (words[i].bbox.x0 + words[i].bbox.x1) / 2;
            return center >= x0 && center <= x1;
          });
          if (line === navigation?.line) {
            if (caption.map(w => w.text).join(" ") !== "Verify at qred.org" ||
                caption.some(word => !(word.confidence >= OCR_REVIEW_THRESHOLD)) ||
                replaced.length !== 3 || mapped.some((w, j) => {
                  const b = words[line.indices[j]].bbox, center = (w.bbox.x0 + w.bbox.x1) / 2;
                  return center < b.x0 || center > b.x1 || w.bbox.y1 <= b.y0 || w.bbox.y0 >= b.y1;
                })) continue;
            if (originalUrl && !coversUrl(mapped[2].bbox, originalUrl, fullUrlRead)) continue;
            mapped.forEach((word, j) => {
              word.confirmedNavigationCaption = true;
              word.bbox = words[line.indices[j]].bbox;
            });
          }
          if (replaced.length) {
            replaced.forEach(i => removed.add(i));
            replacements.set(Math.min(...replaced), mapped);
          }
        } finally { detail.width = detail.height = 0; }
      }
    } finally { await restoreParameters(); }
    words = words.flatMap((word, index) => replacements.get(index) || (removed.has(index) ? [] : [word]));
  }
  return { words, codes };
}

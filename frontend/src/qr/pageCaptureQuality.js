import { locatePaper, pageHomography } from "./paperGeometry.js";
import { estimatePaperColor } from "./paperColor.js";
import { curvedPaperMapping } from "./curvedPaper.js";

// Capture guidance, never a text/authenticity verdict. In particular, blurred
// printing must not be rejected because OCR cannot read it. Measure the physical
// paper boundary and movement; retain the original frame without stacking it.
export const STEADY_CAPTURE_MS = 300;
const MAX_PREVIEW_SIDE = 480;
const FRAME_MARGIN = .025;
const TRACKED_FRAME_MARGIN = .013;
const MAX_PAGE_SHIFT = .027;
const MAX_CORNER_DRIFT = .012;
const MAX_FRAME_GAP_MS = 1500;
const PAGE_CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const DIM_PAPER_LEVEL = 125;
const MORE_LIGHT = "Add light across the page or move it to a brighter spot.";
const CENTER_PAGE = "Center the page in the guide and move closer, keeping all four corners visible.";
const SOFT_PRINT = "The printing looks blurry. Hold the phone parallel to the page and let the camera focus.";

function insideFrame(corners, margin) {
  return corners.every(p => p.x >= margin && p.y >= margin && p.x <= 1 - margin && p.y <= 1 - margin);
}

function moveBack(corners) {
  return { state: "framing", message: "Move back slightly to include all four page corners.", corners };
}

function sameFraming(corners, reference) {
  // Allow the whole sheet to shift with the hand. A corner moving on its own
  // is a change of pose or outline and still has the tighter allowance.
  const dx = corners.reduce((sum, p, i) => sum + (p.x - reference[i].x), 0) / corners.length;
  const dy = corners.reduce((sum, p, i) => sum + (p.y - reference[i].y), 0) / corners.length;
  return Math.hypot(dx, dy) <= MAX_PAGE_SHIFT && corners.every((p, i) =>
    Math.hypot(p.x - reference[i].x - dx, p.y - reference[i].y - dy) <= MAX_CORNER_DRIFT);
}

function preview(image) {
  const scale = Math.min(1, MAX_PREVIEW_SIDE / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.round(image.width * scale), height = Math.round(image.height * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = (Math.floor(y / scale) * image.width + Math.floor(x / scale)) * 4;
    const target = (y * width + x) * 4;
    data[target] = image.data[source]; data[target + 1] = image.data[source + 1];
    data[target + 2] = image.data[source + 2]; data[target + 3] = 255;
  }
  return { data, width, height };
}

function gray(image, x, y) {
  const at = (Math.max(0, Math.min(image.height - 1, Math.round(y))) * image.width
    + Math.max(0, Math.min(image.width - 1, Math.round(x)))) * 4;
  return image.data[at] * .299 + image.data[at + 1] * .587 + image.data[at + 2] * .114;
}

function percentile(values, fraction) {
  return values.sort((a, b) => a - b)[Math.floor((values.length - 1) * fraction)] || 0;
}

// Measure edge spread on the guidance frame. Corner detection uses a smaller
// thumbnail. The paper boundary supplies a focus signal even on a blank sheet.
function measureBoundary(image, corners, mapping) {
  const step = Math.max(1, Math.min(image.width, image.height) / 720);
  const sides = [], edgeSigns = [];
  let printedSides = 0;
  for (let side = 0; side < 4; side++) {
    const a = corners[side], b = corners[(side + 1) % 4], length = distance(a, b);
    const [u, v] = PAGE_CORNERS[side], [nextU, nextV] = PAGE_CORNERS[(side + 1) % 4];
    const nx = (b.y - a.y) / length, ny = (a.x - b.x) / length;
    const scores = [];
    let lighter = 0, darker = 0, paperContinues = 0;
    for (let point = 1; point <= 16; point++) {
      const t = .12 + point / 17 * .76;
      const { x, y } = mapping ? mapping(u + (nextU - u) * t, v + (nextV - v) * t)
        : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const samples = [];
      for (let offset = -8; offset <= 8; offset++) samples.push(gray(image, x + nx * offset * step, y + ny * offset * step));
      // An interior grid on white paper can make a sharp rectangle. Look
      // for the same unbroken paper tone outside and between strokes inside.
      const outside = samples.slice(12), inside = samples.slice(0, 7);
      const paper = Math.max(...outside);
      if (paper - Math.min(...outside) < 5 && Math.abs(Math.max(...inside) - paper) < 5
        && paper - Math.min(...inside) > 15) paperContinues++;
      // A sheet edge has a consistent change from outside to inside. Text
      // near a falsely detected edge can be sharp but varies in both directions.
      const change = (samples[0] + samples[2] + samples[4] - samples[12] - samples[14] - samples[16]) / 3;
      if (change >= 12) lighter++;
      if (change <= -12) darker++;
      const contrast = Math.abs(samples.at(-1) - samples[0]);
      if (contrast < 12) continue;
      let largest = 0;
      for (let i = 1; i < samples.length; i++) largest = Math.max(largest, Math.abs(samples[i] - samples[i - 1]));
      scores.push(Math.min(1, largest / contrast));
    }
    sides.push(scores.length >= 6 ? percentile(scores, .5) : 0);
    edgeSigns.push(lighter >= 10 ? 1 : darker >= 10 ? -1 : 0);
    if (paperContinues >= 8) printedSides++;
  }
  return { sharpness: percentile(sides, .25), consistent: edgeSigns[0] !== 0 && edgeSigns.every(sign => sign === edgeSigns[0]),
    internalPrint: printedSides >= 3 };
}

function samplePage(image, corners) {
  const [tl, tr, br, bl] = corners, values = [];
  // Tiny shifts can move a single sample from paper to a printed module or
  // letter on the same page. Compare local average tones between video frames.
  const step = Math.max(1, Math.min(image.width, image.height) / 320);
  for (let row = 0; row < 16; row++) for (let col = 0; col < 16; col++) {
    const u = (col + .5) / 16, v = (row + .5) / 16;
    const x = (tl.x * (1-u) + tr.x * u) * (1-v) + (bl.x * (1-u) + br.x * u) * v;
    const y = (tl.y * (1-u) + tr.y * u) * (1-v) + (bl.y * (1-u) + br.y * u) * v;
    let sum = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      sum += gray(image, x + dx * step, y + dy * step);
    values.push(sum / 25);
  }
  return values;
}

// Measure how abruptly ink changes on the paper. Average three parallel
// scanlines so isolated sensor noise cannot stand in for a sharp stroke.
// Blank areas supply no focus evidence.
function printLooksSoft(image, map) {
  if (!map) return false;
  const patches = [];
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const center = map(.125 + .75 * col / 7, .125 + .75 * row / 7);
    const cx = Math.round(center.x), cy = Math.round(center.y), edges = [];
    for (const vertical of [false, true]) {
      for (let line = -11; line <= 9; line += 4) {
        let first = 0, previous = 0, largest = 0;
        for (let along = -12; along <= 12; along++) {
          const x = cx + (vertical ? line : along), y = cy + (vertical ? along : line);
          const dx = vertical ? 1 : 0, dy = vertical ? 0 : 1;
          const value = (gray(image, x, y) + gray(image, x - dx, y - dy) + gray(image, x + dx, y + dy)) / 3;
          if (along > -12) largest = Math.max(largest, Math.abs(value - previous));
          if ((along + 12) % 6 === 0) {
            const contrast = Math.abs(value - first);
            if (along > -12 && contrast >= 26) edges.push(largest / contrast);
            first = value;
            largest = 0;
          }
          previous = value;
        }
      }
    }
    if (edges.length >= 3) patches.push(percentile(edges, .5));
  }
  return patches.length >= 4 && percentile(patches, .5) < .38;
}

function paperBrightness(samples) {
  return percentile([...samples], .8);
}

function centerLooksDim(image) {
  const samples = [];
  for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++)
    samples.push(gray(image, x * image.width / 8, y * image.height / 8));
  return paperBrightness(samples) < DIM_PAPER_LEVEL;
}

// A captured still can differ from its preview. Diagnose the measured paper
// after recovery has run, including for files selected from the phone.
export function pageScanQualityFeedback(image, mapping) {
  if (!mapping) return null;
  const corners = PAGE_CORNERS.map(([u, v]) => mapping(u, v));
  const dim = paperBrightness(samplePage(image, corners)) < DIM_PAPER_LEVEL;
  const soft = printLooksSoft(image, mapping);
  const placement = needsFraming(image, corners);
  if (!dim && !soft && !placement) return null;
  return ["No readable seal found.", dim && `The page looks dim. ${MORE_LIGHT}`, soft && SOFT_PRINT,
    placement ? CENTER_PAGE : "Retake the full page with all four corners in view."].filter(Boolean).join(" ");
}

function needsFraming(image, corners) {
  const [tl, tr, br, bl] = corners;
  const width = (distance(tl, tr) + distance(bl, br)) / 2;
  const height = (distance(tl, bl) + distance(tr, br)) / 2;
  // An upright sheet on a wide preview leaves unavoidable side margins.
  // Require most of the dimension that actually limits how close it can fit.
  const fill = Math.max(width / image.width, height / image.height);
  const centerX = (tl.x + tr.x + br.x + bl.x) / (4 * image.width);
  const centerY = (tl.y + tr.y + br.y + bl.y) / (4 * image.height);
  return fill < .74 || (fill < .85 && Math.max(Math.abs(centerX - .5), Math.abs(centerY - .5)) > .085);
}

function pageContentChanged(samples, corners, anchor, captured) {
  const reference = anchor.samples;
  const difference = samples.reduce((sum, value, i) => sum + Math.abs(value - reference[i]), 0) / samples.length;
  if (difference > 9) return true;
  if (!captured || difference <= 2) return false;
  // Keep the fine comparison for a sheet replaced in the same position.
  if (corners.every((p, i) => distance(p, anchor.corners[i]) < 1 / MAX_PREVIEW_SIDE)) return true;
  // Small errors aligning letters and watermark modules produce both darker
  // and lighter samples. Average within patches to distinguish that jitter
  // from a pale change in the printing when deciding to rearm the shutter.
  let total = 0;
  for (let row = 0; row < 16; row += 4) for (let col = 0; col < 16; col += 4) {
    let patch = 0;
    for (let y = row; y < row + 4; y++) for (let x = col; x < col + 4; x++) {
      const i = y * 16 + x;
      patch += samples[i] - reference[i];
    }
    total += Math.abs(patch);
  }
  return total / samples.length > 2;
}

function assessOutline(image, corners, captureOnly, margin, mapping) {
  if (!insideFrame(corners, margin)) return moveBack(corners);
  const pixels = corners.map(p => ({ x: p.x * image.width, y: p.y * image.height }));
  const width = (distance(pixels[0], pixels[1]) + distance(pixels[2], pixels[3])) / 2;
  const height = (distance(pixels[0], pixels[3]) + distance(pixels[1], pixels[2])) / 2;
  // A native still is validated separately for document detail. Its video
  // preview only guides framing and focus, and can be much smaller than the
  // photograph. Requiring 420 preview pixels makes capture impossible on
  // low-resolution streams, even while a well-framed page fills the view.
  const minimumSide = captureOnly ? Math.min(420, Math.min(image.width, image.height) * .6) : 420;
  if (Math.min(width, height) < minimumSide || width * height < image.width * image.height * .28) {
    const sideways = image.height > image.width && width > height && width > image.width * .7;
    const message = sideways ? "Turn your phone sideways to fill the frame, or turn the paper."
      : "Move closer while keeping all four corners visible.";
    return { state: "small", message, corners };
  }
  const samples = samplePage(image, pixels);
  if (paperBrightness(samples) < DIM_PAPER_LEVEL)
    return { state: "dark", message: `The page looks dim. ${MORE_LIGHT} You can also use Capture now.`,
      corners, consistent: mapping ? measureBoundary(image, pixels, mapping).consistent : undefined };
  const { sharpness, consistent, internalPrint } = measureBoundary(image, pixels, mapping);
  if (internalPrint) return moveBack(corners);
  if (sharpness < .45)
    return { state: "soft", message: "The page edges look soft. Hold steady for focus, or use Capture now.", corners, sharpness };
  return { state: "clear", corners, sharpness, consistent, samples };
}

function findPageOutline(image, captureOnly, margin) {
  if (!image?.data || image.data.length !== image.width * image.height * 4 || image.width < 40 || image.height < 40)
    return { state: "framing", message: "Waiting for camera frames…", corners: null };
  const small = preview(image);
  const found = locatePaper({ ...small, paperColor: estimatePaperColor(small) });
  const corners = found?.map(p => ({ x: p.x / small.width, y: p.y / small.height }));
  const initial = corners ? assessOutline(image, corners, captureOnly, margin)
    : { state: "framing", message: "Show all four page corners. Try a contrasting background, or use Capture now.", corners: null };
  const ambiguous = initial.state === "clear" && !initial.consistent;
  if (!captureOnly || (initial.state !== "framing" && !ambiguous && initial.state !== "soft" && initial.state !== "small")) return initial;
  // A missed or clipped outline may receive lighting advice. A second edge
  // hypothesis alone must never start the shutter for that frame.
  if (initial.state === "framing" && !centerLooksDim(small)) return initial;
  if (initial.state === "small") {
    const pixels = corners.map(p => ({ x: p.x * image.width, y: p.y * image.height }));
    if (measureBoundary(image, pixels).consistent) return initial;
  }
  // Uneven lighting can hide the edges. A fabric pattern can also be sharp
  // enough to pass focus while disagreeing about which side is paper.
  const mapping = curvedPaperMapping(image);
  if (!mapping) return ambiguous ? moveBack(corners) : initial;
  const curvedCorners = PAGE_CORNERS.map(([u, v]) => {
    const p = mapping(u, v);
    return { x: p.x / image.width, y: p.y / image.height };
  });
  const curved = assessOutline(image, curvedCorners, captureOnly, margin, mapping);
  if (curved.state === "dark" && curved.consistent) return curved;
  if (initial.state === "framing") return initial;
  if (curved.state === "clear" && (!ambiguous || curved.consistent)) return curved;
  return ambiguous ? moveBack(corners) : initial;
}

export function inspectPageFrame(image, { captureOnly = false } = {}, margin = FRAME_MARGIN) {
  const quality = findPageOutline(image, captureOnly, margin);
  if (quality.state !== "clear" && quality.state !== "dark") return quality;
  const pixels = quality.corners.map(p => ({ x: p.x * image.width, y: p.y * image.height }));
  const misplaced = needsFraming(image, pixels);
  if (quality.state === "dark") {
    return misplaced ? { ...quality, message: `The page looks dim. ${MORE_LIGHT} ${CENTER_PAGE}` } : quality;
  }
  if (misplaced) return { state: "small", message: CENTER_PAGE, corners: quality.corners };
  if (printLooksSoft(image, pageHomography(pixels)))
    return { state: "soft", message: SOFT_PRINT, corners: quality.corners };
  return quality;
}

export function createPageCaptureGate() {
  let anchor = null, lastCorners = null, lastAt = null, startedAt = null, frames = 0, captured = false;
  return {
    update(image, now, options) {
      const continuous = anchor && now >= lastAt && now - lastAt <= MAX_FRAME_GAP_MS;
      // Start a hold with the full border. Let the same tracked page use its
      // existing movement allowance without resetting on a few pixels of sway.
      const margin = continuous ? TRACKED_FRAME_MARGIN : FRAME_MARGIN;
      const measured = inspectPageFrame(image, options, margin);
      let { samples, ...quality } = measured;
      // After capture, a small change in the printing can identify a new page.
      const moved = quality.state === "clear" && (!anchor
        || !sameFraming(quality.corners, anchor.corners)
        || (!captured && !sameFraming(quality.corners, lastCorners))
        || pageContentChanged(samples, quality.corners, anchor, captured));
      // A changed scene needs to qualify on its own before another hold starts.
      if (moved && !insideFrame(quality.corners, FRAME_MARGIN)) quality = moveBack(quality.corners);
      if (quality.state !== "clear") {
        anchor = null; startedAt = null; frames = 0; lastAt = now; captured = false;
        return { ...quality, ready: false, progress: 0 };
      }
      if (captured && !moved) return { ...quality, ready: false, progress: 0, state: "captured",
        message: "Move the page to capture again, or use Capture now." };
      if (moved || !continuous) {
        anchor = measured; startedAt = now; frames = 0; captured = false;
      }
      lastCorners = quality.corners; lastAt = now; frames++;
      const progress = Math.min(1, (now - startedAt) / STEADY_CAPTURE_MS, frames / 3);
      if (progress === 1) captured = true;
      return { ...quality, ready: progress === 1, progress, state: progress === 1 ? "ready" : "hold",
        message: progress === 1 ? "Taking the photo…" : "Keep the page in view — capturing automatically…" };
    },
  };
}

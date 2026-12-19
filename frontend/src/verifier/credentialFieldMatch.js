import { splitOcrLine } from "../ocrLineGeometry.js";
import { validObservedBox } from "./photoReadingOrder.js";
import { MAX_PHOTO_TOKENS, OCR_REVIEW_THRESHOLD } from "./photoTextComparison.js";
import { labelAliases, labelKey } from "./credentialLabels.js";

export const observationText = words => words.map(w => w.text).join(" ").normalize("NFC");

export function splitLabel(words, identify, maxWords = 5) {
  for (let n = Math.min(maxWords, words.length); n > 0; n--) {
    const label = words.slice(0, n), last = label.at(-1);
    const colon = last.text.indexOf(":");
    const attached = colon > 0 && colon < last.text.length - 1;
    if (attached) label[n - 1] = { ...last, text: last.text.slice(0, colon) };
    const role = identify(label);
    if (!role) continue;
    const value = words.slice(n);
    if (attached) value.unshift({ ...last, text: last.text.slice(colon + 1) });
    return { role, words: value, label, attached };
  }
  return { words };
}

const weak = words => words.some(w => !(w.confidence >= OCR_REVIEW_THRESHOLD && w.confidence <= 100));

function weakLabel(words) {
  if (!words?.length) return false;
  const total = words.reduce((sum, word) =>
    sum + (Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence <= 100 ? word.confidence : NaN), 0);
  return !(total / words.length >= OCR_REVIEW_THRESHOLD);
}

function nearbyLabel(word, headings) {
  const b = word.bbox, h = b.y1 - b.y0;
  let nearest = Infinity, found;
  for (const heading of headings) {
    const left = heading.label[0].bbox, right = heading.label.at(-1).bbox;
    if (h > 3 * (left.y1 - left.y0)) continue;
    const overlap = Math.min(b.y1, left.y1) - Math.max(b.y0, left.y0);
    const gap = b.y0 - left.y1;
    const beside = overlap >= Math.min(h, left.y1 - left.y0) / 2 && right.x1 <= b.x0;
    const below = gap >= 0 && gap <= 2 * h && Math.abs(left.x0 - b.x0) <= 2 * h;
    const distance = beside ? (b.x0 - right.x1) / 10 : below ? gap : Infinity;
    if (distance <= 2 * h && distance < nearest) {
      nearest = distance;
      found = heading;
    } else if (found && distance === nearest) {
      found = { ...found, uncertain: true };
    }
  }
  return found;
}

function sectionLabels(lines, template) {
  const sections = template.map(({ headings, fields }) => ({
    headings: labelAliases(...headings),
    labels: new Map(Object.entries(fields).flatMap(([role, names]) => labelAliases(...names).map(name => [name, role]))),
  }));
  const anchors = [];
  for (const line of lines) {
    const heading = labelKey(observationText(line));
    const section = sections.find(item => item.headings.includes(heading));
    if (section) anchors.push({ line, section, box: line[0].bbox });
  }
  const distinct = new Set(anchors.map(a => a.section)).size;
  if (!distinct) return;
  const headingLines = new Set(anchors.filter(a => a.line.length > 1).map(a => a.line));
  const repeated = distinct < anchors.length;
  return (line, generic) => {
    if (headingLines.has(line)) return { words: [] };
    if (anchors.length > 2 * sections.length) return { ...generic, uncertain: true };
    const box = line[0].bbox;
    const above = anchors.filter(a => {
      const h = Math.max(a.box.y1 - a.box.y0, box.y1 - box.y0);
      return Math.abs(a.box.x0 - box.x0) <= 2 * h && a.box.y1 <= box.y0 && box.y0 - a.box.y1 <= 12 * h;
    }).sort((a, b) => b.box.y1 - a.box.y1);
    const anchor = above[0];
    if (!anchor) return;
    const row = splitLabel(line, label => anchor.section.labels.get(labelKey(observationText(label))));
    if (!row.role || generic.label?.length > row.label.length) return;
    if (distinct < 2) return { ...generic, uncertain: true };
    return { ...row, uncertain: repeated || weakLabel(anchor.line) || above[1]?.box.y1 >= anchor.box.y0 };
  };
}

export function valueRows({ words, width, height }, parseLine, template) {
  if (words.length > MAX_PHOTO_TOKENS || words.reduce((n, word) => n + word.text.length, 0) > 60000)
    throw new RangeError("Too much text on this page.");
  const lines = splitOcrLine(words).filter(line => line.every(({ bbox }) =>
    validObservedBox(bbox) && bbox.x1 <= width && bbox.y1 <= height));
  const scoped = template && sectionLabels(lines, template);
  const parsed = lines.map(line => {
    const generic = parseLine(line);
    return scoped?.(line, generic) || generic;
  });
  const headings = parsed.filter(line => !line.words.length && line.label);
  return parsed.map(row => {
    const label = row.role || !row.words.length ? row : nearbyLabel(row.words[0], headings);
    return { role: label?.role, words: row.words, uncertain: label?.uncertain || weakLabel(label?.label) };
  });
}

export function compareField(field, candidates) {
  if (!candidates.length) return { ...field, status: "missing", observed: "", boxes: [] };
  const expected = field.value.normalize("NFC");
  const differs = c => (c.comparison ?? c.observed) !== expected;
  const selected = candidates.find(differs) || candidates[0];
  const { words, observed } = selected;
  const alternatives = [...new Set(candidates.map(c => c.observed))].filter(v => v !== observed).slice(0, 4);
  const unclear = selected.uncertain || candidates.length > 1 || weak(words);
  const status = unclear ? "uncertain" : differs(selected) ? "different" : "match";
  return { ...field, status, observed, boxes: words.map(w => w.bbox), ...(alternatives.length && { alternatives }) };
}

function findUnlabelledValue(field, rows) {
  const expected = field.value.trim().split(/\s+/);
  if (expected.length > 24) return [];
  for (const row of rows) {
    if (row.role) continue;
    for (let i = 0; i + expected.length <= row.words.length; i++) {
      if (expected.every((part, j) => part === row.words[i + j].text)) {
        return [{ words: row.words.slice(i, i + expected.length), observed: field.value, uncertain: true }];
      }
    }
  }
  return [];
}

export function matchLabelledFields(fields, page) {
  const labels = new Map();
  for (const field of fields) {
    for (const alias of field.aliases) labels.set(alias, (labels.get(alias) || 0) + 1);
  }
  function identify(words) {
    const label = labelKey(observationText(words));
    return labels.has(label) ? label : undefined;
  }
  const rows = valueRows(page, line => splitLabel(line, identify));
  return fields.map(field => {
    const candidates = rows.filter(row => field.aliases.includes(row.role) && row.words.length)
      .map(({ role, words, uncertain }) => ({ words, observed: observationText(words), uncertain: uncertain || labels.get(role) !== 1 }));
    return compareField(field, candidates.length ? candidates : findUnlabelledValue(field, rows));
  });
}

export function matchLicenseFront(fields, page) {
  return matchLabelledFields(fields, page).map(field => {
    if (!["DBA", "DBB", "DBD"].includes(field.id) || !/^\d{8}$/.test(field.value)) return field;
    if (!/^(?:\d{2}([/-])\d{2}\1\d{4}|\d{4}([/-])\d{2}\2\d{2})$/.test(field.observed)) return field;
    let digit = 0;
    const displayValue = field.observed.replace(/\d/g, () => field.value[digit++]);
    const status = field.status === "different" && displayValue === field.observed ? "match" : field.status;
    return { ...field, displayValue, status };
  });
}

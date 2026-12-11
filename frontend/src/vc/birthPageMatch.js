import { splitOcrLine } from "../ocrLineGeometry.js";
import { validObservedBox } from "../verifier/photoReadingOrder.js";
import { MAX_PHOTO_TOKENS, OCR_REVIEW_THRESHOLD } from "../verifier/photoTextComparison.js";

const labels = {
  birthDate: /^(date of birth|birth ?date|d\.?o\.?b\.?)$/,
  otherDate: /^(date (issued|filed|registered|of (issue|certification|registration|filing))|issued|certified|filed|registered|(certification|issue|registration|filing|expiration) date|expires)$/,
  name: /^(name( of (child|registrant|newborn))?|child's name|newborn name)$/,
  mother: /^(mother('s name)?|name of mother)$/,
  father: /^(father('s name)?|name of father)$/,
  prior: /^(prior name|maiden name( of mother)?|mother's maiden name|name (prior to|before) marriage)$/,
  gender: /^(sex|gender)$/,
  addressLocality: /^(city|town|locality)$/,
  addressRegion: /^(state|region|province)$/,
  streetAddress: /^street( address)?$/,
  postalCode: /^(zip( code)?|postal code)$/,
  addressCountry: /^country$/,
};

const textOf = words => words.map(w => w.text).join(" ").trim().normalize("NFC");
const key = text => text.toLowerCase().replaceAll("’", "'").replace(/[:,]$/, "");
const fieldRole = field => field.id.startsWith("parent") ? field.label.toLowerCase()
  : field.id.startsWith("priorName") ? "prior" : field.id;

function labelOf(words) {
  const text = key(textOf(words));
  return Object.keys(labels).find(role => labels[role].test(text));
}

function parseLine(words, identify) {
  for (let n = Math.min(5, words.length); n > 0; n--) {
    const label = words.slice(0, n), last = label.at(-1);
    const colon = last.text.indexOf(":");
    const attached = colon > 0 && colon < last.text.length - 1;
    if (attached) label[n - 1] = { ...last, text: last.text.slice(0, colon) };
    const role = identify(label);
    if (!role) continue;
    if (role === "addressLocality" && !attached && words[1]?.text.endsWith(",")) break;
    const value = words.slice(n);
    if (attached) value.unshift({ ...last, text: last.text.slice(colon + 1) });
    return { role, words: value, label };
  }
  const suffix = identify(words.slice(-1));
  if (suffix === "mother" || suffix === "father") return { role: suffix, words: words.slice(0, -1) };
  return { words };
}

function nearbyLabel(word, headings) {
  const b = word.bbox, h = b.y1 - b.y0;
  let nearest = Infinity, role;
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
      role = heading.role;
    }
  }
  return role;
}

export function valueRows({ words, width, height }, identify = labelOf) {
  if (words.length > MAX_PHOTO_TOKENS || words.reduce((n, word) => n + word.text.length, 0) > 60000)
    throw new RangeError("Too much text on this page.");
  const lines = splitOcrLine(words).filter(line => line.every(({ bbox }) =>
    validObservedBox(bbox) && bbox.x1 <= width && bbox.y1 <= height)).map(line => parseLine(line, identify));
  const headings = lines.filter(line => !line.words.length);
  return lines.map(({ role, words }) => ({
    role: role || (words.length ? nearbyLabel(words[0], headings) : undefined), words,
  }));
}

const isoDate = /^\d{4}-\d\d-\d\d$/;
const numericDate = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})$/;

function precedingLabel(words, end) {
  for (let n = Math.min(end, 3); n > 0; n--) {
    const role = labelOf(words.slice(end - n, end));
    if (role) return role;
  }
}

function splitDateLabels(row) {
  const words = [];
  for (const word of row) {
    const colon = word.text.indexOf(":");
    if (colon > 0 && /[0-9]/.test(word.text.charAt(colon + 1))) {
      const label = { ...word, text: word.text.slice(0, colon) };
      const context = words.slice(-2).concat(label);
      const role = precedingLabel(context, context.length);
      if (role === "birthDate" || role === "otherDate") {
        words.push(label, { ...word, text: word.text.slice(colon + 1) });
        continue;
      }
    }
    words.push(word);
  }
  return words;
}

function dates(field, rows) {
  const candidates = [];
  for (const row of rows) {
    const words = splitDateLabels(row.words);
    for (let i = 0; i < words.length; i++) {
      if (!/^\d/.test(words[i].text)) continue;
      for (let n = 1; n <= 5 && i + n <= words.length; n++) {
        const span = words.slice(i, i + n), raw = textOf(span).replace(/\s/g, "");
        const observed = raw.replace(/[.,;:]$/, "");
        if (!numericDate.test(observed)) continue;
        const context = precedingLabel(words, i) || (i === 0 ? row.role : undefined);
        if (context !== "otherDate") candidates.push({
          words: span, observed, labelled: context === "birthDate", uncertain: !isoDate.test(raw),
        });
        break;
      }
    }
  }
  const labelled = candidates.filter(c => c.labelled);
  if (labelled.some(c => c.observed !== field.value)) return labelled;
  if (labelled.length) return candidates.filter(c => c.labelled || c.observed !== field.value);
  return candidates.map(c => ({ ...c, uncertain: true }));
}

function values(field, rows, reserved) {
  const role = fieldRole(field);
  const labelled = rows.filter(row => row.role === role && row.words.length && row.words.length <= 24 && textOf(row.words).length <= 256);
  if (labelled.length) return labelled.map(({ words }) => ({ words, observed: textOf(words).replace(/,$/, "") }));
  const value = key(field.value.normalize("NFC")), n = value.split(/\s+/).length;
  const matches = [], guesses = [];
  const unreadLabel = rows.some(row => row.role === role);
  const isName = ["mother", "father", "prior", "name"].includes(role);
  if (n > 24) return matches;
  for (const row of rows) {
    if (row.role) continue;
    for (let i = 0; i + n <= row.words.length; i++) {
      const words = row.words.slice(i, i + n);
      if (words.some(word => reserved.has(word))) continue;
      const observed = textOf(words).replace(/,$/, "");
      const read = key(observed);
      if (read === value) matches.push({ words, observed, uncertain: unreadLabel || (isName && row.words.length !== n) });
      else if (value.length >= 5 && read.length === value.length) {
        let edits = 0;
        for (let j = 0; j < value.length && edits <= 1; j++) if (value[j] !== read[j]) edits++;
        if (edits === 1) guesses.push({ words, observed, uncertain: true });
      }
    }
  }
  return matches.length ? matches : guesses;
}

export function compareField(field, candidates) {
  if (!candidates.length) return { ...field, status: "missing", observed: "", boxes: [] };
  const expected = field.value.normalize("NFC");
  const selected = candidates.find(c => c.observed !== expected) || candidates[0];
  const { words, observed } = selected;
  const alternatives = [...new Set(candidates.map(c => c.observed))].filter(v => v !== observed).slice(0, 4);
  const unclear = selected.uncertain || candidates.length > 1 || words.some(w => !(w.confidence >= OCR_REVIEW_THRESHOLD && w.confidence <= 100));
  const status = unclear ? "uncertain" : observed === expected ? "match" : "different";
  return { ...field, status, observed, boxes: words.map(w => w.bbox), ...(alternatives.length && { alternatives }) };
}

export function matchBirthFields(fields, page) {
  const rows = valueRows(page), reserved = new Set(), results = new Map();
  for (const field of [...fields].sort((a, b) => b.value.length - a.value.length)) {
    const candidates = field.id === "birthDate" ? dates(field, rows) : values(field, rows, reserved);
    if (candidates.length === 1 && !candidates[0].uncertain)
      candidates[0].words.forEach(word => reserved.add(word));
    results.set(field.id, compareField(field, candidates));
  }
  return fields.map(field => results.get(field.id));
}

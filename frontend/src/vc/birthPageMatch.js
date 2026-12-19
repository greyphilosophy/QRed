import templates from "../verifier/credentialTemplates.json";
import { compareField, observationText, splitLabel, valueRows } from "../verifier/credentialFieldMatch.js";
import { labelKey, printedLabels } from "../verifier/credentialLabels.js";

const template = templates.BirthCertificateCredential;
const roles = new Map();
for (const [role, names] of Object.entries({
  ...template.recordLabels,
  birthDate: printedLabels.birthDate,
  otherDate: [...printedLabels.issueDate, ...printedLabels.expiryDate, "Issued"],
  registrationDate: ["Registration date", "Date of registration", "Registered", "Date registered",
    "Date filed", "Date of filing", "Filed", "Filing date"],
  certificationDate: ["Certification date", "Date of certification", "Certified"],
  certificateNumber: ["Certificate number", "Certificate no.", "Certificate #"],
  gender: ["Gender"],
  sex: ["Sex", "Sex at birth"],
  addressLocality: printedLabels.addressLocality,
  addressRegion: printedLabels.addressRegion,
  streetAddress: printedLabels.streetAddress,
  postalCode: printedLabels.postalCode,
  addressCountry: ["Country"],
  county: ["County"],
  nameSuffix: ["Suffix", "Name suffix"],
})) {
  for (const name of names) roles.set(labelKey(name), role);
}

// Reuse the same labels for a section heading and a fully qualified line.
const sections = structuredClone(template.sections);
function addPerson(section, prefix, qualifiers, labels) {
  for (const [key, names] of Object.entries(labels)) {
    const role = prefix ? prefix + key[0].toUpperCase() + key.slice(1) : key;
    section.fields[role] = [...(section.fields[role] || []), ...names];
    for (const name of names) {
      for (const qualifier of qualifiers) roles.set(labelKey(qualifier + " " + name), role);
    }
  }
}
addPerson(sections[0], "", ["Child", "Child's", "Newborn"], { ...template.personLabels, nameSuffix: ["Suffix"] });
for (const part of ["addressLocality", "county", "addressRegion", "addressCountry"]) {
  for (const label of template.personLabels[part]) roles.set(labelKey(label), part);
}
for (const [i, title] of ["Mother", "Father", "Parent 1", "Parent 2"].entries()) {
  const numbered = i >= 2;
  const prefix = numbered ? "p" + (i - 1) : title.toLowerCase();
  const section = numbered ? { headings: [title, title + " information"], fields: {} } : sections[i + 1];
  if (numbered) {
    sections.push(section);
    roles.set(labelKey(title), prefix + "Label");
    addPerson(section, prefix, [title], template.numberedParentLabels);
  }
  for (const labels of [template.personLabels, template.parentLabels]) {
    addPerson(section, prefix, [title, title + "'s"], labels);
  }
}

const nameLabels = {
  name: /^(name( of (child|registrant|newborn))?|child's name|newborn name)$/,
  mother: /^(mother('s name)?|name of mother)$/,
  father: /^(father('s name)?|name of father)$/,
  prior: /^(prior name|maiden name|name (prior to|before) marriage)$/,
  motherPrior: /^(maiden name of mother|mother's maiden name)$/,
};

const textOf = words => observationText(words).trim();
const key = text => text.toLowerCase().replaceAll("’", "'").replace(/[:,]$/, "");
const fieldRole = field => field.role ?? (field.id.startsWith("parent") ? field.label.toLowerCase()
  : field.id.startsWith("priorName") ? "prior" : field.id);

function labelOf(words) {
  const text = labelKey(textOf(words));
  return roles.get(text) || Object.keys(nameLabels).find(role => nameLabels[role].test(text));
}

function birthLine(words) {
  const row = splitLabel(words, labelOf, 7);
  if (row.role === "addressLocality" && !row.attached && row.words[0]?.text.endsWith(",")) return { words };
  if (row.role) return row;
  const suffix = labelOf(words.slice(-1));
  if (suffix === "mother" || suffix === "father") return { role: suffix, label: words.slice(-1), words: words.slice(0, -1) };
  return row;
}

const otherDates = new Set(["otherDate", "registrationDate", "certificationDate"]);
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
      if (role === "birthDate" || otherDates.has(role)) {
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
        const labelled = context === field.id;
        if (labelled || (field.id === "birthDate" && !otherDates.has(context))) candidates.push({
          words: span, observed, labelled, uncertain: row.uncertain || !isoDate.test(raw),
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

function fieldRoles(field, fields) {
  const role = fieldRole(field);
  const place = /^(p[12]|mother|father)(AddressRegion|AddressLocality|AddressCountry|County)$/.exec(role);
  if (place) return [role, place[1] + "BirthPlace"];
  if (role === "gender" && !field.requireLabel) return ["gender", "sex"];
  if (role !== "prior") return [role];
  const parent = fields.find(f => f.id === "parent" + field.id.slice("priorName".length));
  return parent ? [role, fieldRole(parent) + "Prior"] : [role];
}

function values(field, rows, reserved, roles) {
  const names = roles.get(field.id);
  const applies = row => names.includes(row.role);
  const labelled = rows.filter(row => applies(row) && row.words.length && row.words.length <= 24 && textOf(row.words).length <= 256);
  if (labelled.length) return labelled.map(({ words, role: printed, uncertain }) => {
    const observed = textOf(words).replace(/,$/, "");
    if (field.id === "deceased" || field.id === "amended") {
      if (!/^(yes|no)$/i.test(observed)) uncertain = true;
      else return { words, observed, comparison: observed.toLowerCase() === "yes" ? "Yes" : "No", uncertain };
    }
    return { words, observed,
      uncertain: uncertain || [...roles.values()].filter(group => group.includes(printed)).length > 1 };
  });
  if (field.requireLabel) return [];
  const value = key(field.value.normalize("NFC")), n = value.split(/\s+/).length;
  const matches = [], guesses = [];
  const unreadLabel = rows.some(applies);
  const nameRoles = ["mother", "father", "prior", "name"];
  const isName = nameRoles.includes(names[0]);
  const severalNames = isName && [...roles.values()].filter(group => nameRoles.includes(group[0])).length > 1;
  if (n > 24) return matches;
  for (const row of rows) {
    if (row.role) continue;
    for (let i = 0; i + n <= row.words.length; i++) {
      const words = row.words.slice(i, i + n);
      if (words.some(word => reserved.has(word))) continue;
      const observed = textOf(words).replace(/,$/, "");
      const read = key(observed);
      if (read === value) matches.push({ words, observed, uncertain: unreadLabel || severalNames || (isName && row.words.length !== n) });
      else if (value.length >= 5 && read.length === value.length) {
        let edits = 0;
        for (let j = 0; j < value.length && edits <= 1; j++) if (value[j] !== read[j]) edits++;
        if (edits === 1) guesses.push({ words, observed, uncertain: true });
      }
    }
  }
  return matches.length ? matches : guesses;
}

export function matchBirthFields(fields, page) {
  const rows = valueRows(page, birthLine, sections);
  const roles = new Map(fields.map(field => [field.id, fieldRoles(field, fields)]));
  const reserved = new Set(), results = new Map();
  for (const field of [...fields].sort((a, b) => b.value.length - a.value.length)) {
    const candidates = field.id === "birthDate" || otherDates.has(field.id)
      ? dates(field, rows) : values(field, rows, reserved, roles);
    if (candidates.length === 1 && !candidates[0].uncertain)
      candidates[0].words.forEach(word => reserved.add(word));
    results.set(field.id, compareField(field, candidates));
  }
  return fields.map(field => results.get(field.id));
}

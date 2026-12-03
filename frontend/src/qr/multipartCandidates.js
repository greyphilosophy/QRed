import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";

// A photograph contains a few printed symbols, even when a whole document has
// thousands of chunks. Never turn ambiguous optical readings into an unbounded
// Cartesian search or retain decoded document bodies in the candidate cache.
export const MAX_PHOTO_MULTIPART_CHECKS = 32;
export const MAX_PHOTO_MULTIPART_PARTS = 16;
export const MAX_PHOTO_MULTIPART_CHARACTERS = 64 * 1024;

export function actionTexts(action) {
  return action?.status === "found" ? [action.text]
    : action?.status === "found-multiple" && Array.isArray(action.texts) ? action.texts : [];
}

function groupsFor(action) {
  const groups = new Map();
  for (const text of new Set(actionTexts(action))) {
    const record = decodeSeal(text);
    if (!record) return null;
    const key = record.document_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ text, record });
  }
  return groups;
}

function candidateParts(group) {
  const first = group[0].record;
  if (!first.multipart || first.seal_sheet || first.total_chunks > MAX_PHOTO_MULTIPART_PARTS ||
      group.some(({ record }) => record.version !== first.version || record.multipart !== first.multipart ||
        record.seal_sheet || record.total_chunks !== first.total_chunks)) return null;
  const parts = Array.from({ length: first.total_chunks }, () => []);
  for (const item of group) parts[item.record.chunk_number].push(item);
  return parts.every(part => part.length) ? parts : null;
}

// Complete indexes are a candidate for integrity checking, not proof that a
// page has been recovered. Withhold those candidates from watchdog progress
// until the asynchronous worker has checked their assembled bytes.
export function hasCompleteMultipartCandidate(action) {
  const groups = groupsFor(action);
  return groups && [...groups.values()].some(group => candidateParts(group));
}

function* combinations(parts) {
  const positions = new Array(parts.length).fill(0);
  const selected = () => parts.map((part, index) => part[positions[index]].text);
  yield selected();
  // Most printed pieces were already read correctly. Prefer changing one
  // piece at a time before combinations that replace several stable readings.
  // Within a piece, new optical evidence gets the first opportunity.
  function* changes(start, remaining) {
    if (!remaining) { yield selected(); return; }
    for (let index = start; index <= parts.length - remaining; index++) {
      for (let variant = parts[index].length - 1; variant > 0; variant--) {
        positions[index] = variant;
        yield* changes(index + 1, remaining - 1);
      }
      positions[index] = 0;
    }
  }
  for (let count = 1; count <= parts.length; count++) yield* changes(0, count);
}

export function createMultipartCandidateResolver({ publicKey = "", canAuthenticate,
  shouldContinue = () => true } = {}) {
  const ids = new Map(), cache = new Map();
  let checks = 0;
  const id = text => {
    if (!ids.has(text)) ids.set(text, ids.size);
    return ids.get(text);
  };

  return async action => {
    const texts = [...new Set(actionTexts(action))];
    if (texts.reduce((length, text) => length + (text?.length || 0), 0) > MAX_PHOTO_MULTIPART_CHARACTERS) {
      return { action, retry: false, bounded: true };
    }
    const groups = groupsFor(action);
    if (!groups) return { action, retry: false };
    const output = [], skipPayloads = [];
    let retry = false, bounded = false, changed = texts.length !== actionTexts(action).length;
    for (const group of groups.values()) {
      const parts = candidateParts(group);
      if (!parts) { output.push(...group.map(item => item.text)); continue; }
      // Stable IDs preserve the first reading for each piece even when later
      // stages return their new readings before the retained partials.
      for (const item of group) id(item.text);
      for (const part of parts) part.sort((a, b) => id(a.text) - id(b.text));
      let selected = null, signatureFailed = false;
      for (const candidate of combinations(parts)) {
        if (!shouldContinue()) break;
        const key = candidate.map(id).join(",");
        let result = cache.get(key);
        if (!result) {
          if (checks >= MAX_PHOTO_MULTIPART_CHECKS) { bounded = true; break; }
          checks++;
          const verified = await verifyQRedSeals(candidate, publicKey);
          // record_id is produced only after the complete chunk digest,
          // envelope format and body have passed normal verifier checks.
          // A wrong/missing key still has the usual INVALID/UNVERIFIED result;
          // it is never evidence that an optical reading must be discarded.
          const intact = typeof verified.record_id === "string";
          result = { intact, signatureFailed: intact && verified.status === "INVALID" &&
            Boolean(await canAuthenticate?.(verified)) };
          cache.set(key, result);
        }
        if (result.intact) {
          selected = candidate; signatureFailed = result.signatureFailed; break;
        }
      }
      if (selected) {
        output.push(...selected);
        changed ||= group.length !== selected.length || group.some(item => !selected.includes(item.text));
      } else output.push(...group.map(item => item.text));
      if (!selected || signatureFailed) {
        retry = true;
        skipPayloads.push(...group.map(item => item.text));
      }
    }
    return { action: changed ? { ...action, status: "found-multiple", texts: output } : action,
      retry, skipPayloads, bounded, checks };
  };
}

import { MAX_HEALTH_CARD_CHUNKS } from "./limits.js";
import { check } from "./error.js";

export function parseChunk(text) {
  check(typeof text === "string" && text.length <= 2400);
  const match = /^shc:\/(?:(\d{1,2})\/(\d{1,2})\/)?(\d+)$/i.exec(text);
  check(match);
  const [, position, count, digits] = match;
  const index = Number(position ?? 1), total = Number(count ?? 1);
  check(!position || (position === String(index) && count === String(total) &&
    total >= 2 && total <= MAX_HEALTH_CARD_CHUNKS && index >= 1 && index <= total));
  check(digits.length % 2 === 0 && digits.length <= 2 * (total > 1 ? 1191 : 1195));
  let part = "";
  for (let i = 0; i < digits.length; i += 2) part += String.fromCharCode(45 + Number(digits.slice(i, i + 2)));
  check(/^[a-zA-Z0-9._-]+$/.test(part));
  return { index, total, part };
}

export function assembleChunks(texts) {
  check(Array.isArray(texts) && texts.length > 0 && texts.length <= 2 * MAX_HEALTH_CARD_CHUNKS);
  const parts = new Map();
  let total;
  for (const text of texts) {
    const chunk = parseChunk(text);
    total ??= chunk.total;
    check(total === chunk.total && (!parts.has(chunk.index) || parts.get(chunk.index) === chunk.part), "conflict");
    parts.set(chunk.index, chunk.part);
  }
  const complete = parts.size === total;
  const jws = complete ? Array.from({ length: total }, (_, i) => parts.get(i + 1)).join("") : null;
  return { received: parts.size, total, complete, jws };
}

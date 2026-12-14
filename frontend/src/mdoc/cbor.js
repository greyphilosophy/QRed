import { Tagged, Tokenizer, Type } from "cborg";
import { strictUtf8 } from "../byteCodec.js";

export const MAX_MDOC_BYTES = 1024 * 1024;

export function requireMdoc(condition, code = "format") {
  if (!condition) throw Object.assign(new Error("Unusable mobile document"), { code });
}

export function readCbor(input) {
  requireMdoc(input instanceof Uint8Array && input.length > 0 && input.length <= MAX_MDOC_BYTES);
  const bytes = new Uint8Array(input);
  const reader = new Tokenizer(bytes, {
    allowIndefinite: false, allowUndefined: false, allowBigInt: false, retainStringBytes: true,
  });
  let tokens = 0;

  function read(depth) {
    requireMdoc(depth <= 24 && ++tokens <= 8192 && !reader.done());
    const start = reader.pos();
    const { type, value, byteValue } = reader.next();
    if (type === Type.tag) {
      requireMdoc([0, 18, 24, 1004].includes(value));
      const item = new Tagged(value, read(depth + 1));
      if (value === 24) {
        requireMdoc(item.value instanceof Uint8Array);
        item.encoded = bytes.subarray(start, reader.pos());
      }
      return item;
    }
    if (type === Type.array || type === Type.map) {
      requireMdoc(Number.isInteger(value) && value <= 1024);
      if (type === Type.array) return Array.from({ length: value }, () => read(depth + 1));
      const map = new Map();
      for (let i = 0; i < value; i++) {
        const key = read(depth + 1);
        requireMdoc((typeof key === "string" || Number.isSafeInteger(key)) && !map.has(key));
        map.set(key, read(depth + 1));
      }
      return map;
    }
    if (type === Type.string) return byteValue ? strictUtf8.decode(byteValue) : value;
    requireMdoc(type.terminal && type !== Type.break && type !== Type.undefined && type !== Type.float);
    return value;
  }

  const result = read(0);
  requireMdoc(reader.done());
  return result;
}

export function record(value, keys, optional = []) {
  requireMdoc(value instanceof Map && keys.every(key => value.has(key)) &&
    [...value.keys()].every(key => keys.includes(key) || optional.includes(key)));
  return value;
}

export function text(value, limit = 256) {
  requireMdoc(typeof value === "string" && value.length > 0 && value.length <= limit &&
    !/[\p{Cc}\p{Bidi_Control}\p{Cs}\uFEFF\uFFFD]/u.test(value));
  return value;
}

export function readTime(value) {
  requireMdoc(value instanceof Tagged && value.tag === 0 && typeof value.value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value.value));
  const time = Date.parse(value.value);
  requireMdoc(Number.isFinite(time) && new Date(time).toISOString() === value.value.replace("Z", ".000Z"));
  return time;
}

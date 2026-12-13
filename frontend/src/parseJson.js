import { strictUtf8 } from "./byteCodec.js";

export function parseJson(bytes) {
  const text = strictUtf8.decode(bytes);
  const document = JSON.parse(text);
  // Compare decoded names so Unicode escapes cannot hide repeated members.
  const objects = [];
  for (const [part, name] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}]/g)) {
    if (part === "{") objects.push(new Set());
    else if (part === "}") objects.pop();
    else if (part.endsWith(":")) {
      const names = objects.at(-1), field = JSON.parse(name);
      if (names.has(field)) throw Error("Duplicate field");
      names.add(field);
    }
  }
  return document;
}

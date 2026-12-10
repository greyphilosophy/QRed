// Shared Node-only fixture support. Never import into production application code.
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const fixturesRoot = resolve(import.meta.dirname, "../../../tests/fixtures") + sep;
export function fixturePath(...parts) {
  const path = resolve(fixturesRoot, ...parts);
  const rel = relative(fixturesRoot, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) {
    throw Error("Fixture path must remain inside tests/fixtures");
  }
  return path;
}
export function readFixture(...parts) {
  return readFileSync(fixturePath(...parts));
}
export function readFixtureJson(...parts) {
  return JSON.parse(readFixture(...parts).toString("utf8"));
}

// The repository's published demonstration seed is for fictional documents.
// Preserve padded and unpadded forms, since historical fixture APIs use both.
const identity = readFixtureJson("demo-identity.json");
export const paddedDemoKeys = Object.freeze({ privateKey: identity.privateKey, publicKey: identity.publicKey });
export const unpaddedDemoKeys = Object.freeze(Object.fromEntries(
  Object.entries(paddedDemoKeys).map(([key, value]) => [key, value.replace(/=+$/, "")])
));

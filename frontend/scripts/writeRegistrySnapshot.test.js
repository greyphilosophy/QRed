import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeRegistrySnapshot } from "./updateRegistrySnapshot.mjs";

const files = { "list.json": "new list", "list.sig": Buffer.from([0, 255, 1]) };
const names = ["list.json", "list.sig", "release.json"];
const release = { version: "next" };
let directory;
const read = name => readFileSync(join(directory, name));

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "qred-snapshot-"));
  for (const name of names) writeFileSync(join(directory, name), "original " + name);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("publishes exact data and signature bytes before their release metadata", () => {
  const replace = vi.fn(renameSync);
  writeRegistrySnapshot(directory, files, release, replace);
  expect(replace.mock.calls.map(([, path]) => basename(path))).toEqual(names);
  expect(read("list.json").toString()).toBe("new list");
  expect(read("list.sig")).toEqual(files["list.sig"]);
  expect(read("release.json").toString()).toBe(JSON.stringify(release, null, 2) + "\n");
  expect(readdirSync(directory).sort()).toEqual(names);
});

it("stages all files before touching the live list", () => {
  const replace = vi.fn(renameSync);
  expect(() => writeRegistrySnapshot(directory, { ...files, "list.sig": undefined }, release, replace)).toThrow();
  expect(replace).not.toHaveBeenCalled();
  expect(readdirSync(directory).sort()).toEqual(names);
});

it.each(names)("restores the previous snapshot when replacing %s fails", name => {
  expect(() => writeRegistrySnapshot(directory, files, release, (from, to) => {
    if (basename(to) === name) throw new Error("publish failed");
    renameSync(from, to);
  })).toThrow("publish failed");
  for (const file of names) expect(read(file).toString()).toBe("original " + file);
  expect(readdirSync(directory).sort()).toEqual(names);
});

it("retains the recovery copy and restores the other files even if one rollback fails", () => {
  // An unconditional cleanup would erase the only remaining original signature.
  expect(() => writeRegistrySnapshot(directory, files, release, (from, to) => {
    if (basename(to) === "release.json") throw new Error("publish failed");
    if (basename(from) === "list.sig.bak") throw new Error("restore failed");
    renameSync(from, to);
  })).toThrow(/recovery files/);
  const stage = readdirSync(directory).find(name => name.startsWith(".update-"));
  expect(read(join(stage, "list.sig.bak")).toString()).toBe("original list.sig");
  expect(read("list.json").toString()).toBe("original list.json");
  expect(read("release.json").toString()).toBe("original release.json");
});

import { expect, it } from "vitest";
import { checkProfile, matchBrowser, parseRequest, releaseRequest } from "./policy.js";

const profile = {
  basis: "table3-candidate", browser: "Chrome", major: 150, system: "Windows", systemVersion: "11",
  hardware: "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4", review: "LAB-1",
  releaseKey: "a".repeat(42) + "A", sequence: 1, issued: 100, expires: 200,
};
const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150.0.0.0 Safari/537.36";

it.each([
  [{}, win],
  [{ browser: "Edge", major: 148 }, win + " Edg/148.0"],
  [{ browser: "Firefox", major: 152 }, "Mozilla/5.0 (Windows NT 10.0) Firefox/152.0"],
  [{ browser: "Safari", major: 26, system: "macOS", systemVersion: "26", hardware: "MacBook Air (M2, 2022)" },
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.1 Safari/605.1.15"],
])("screens the declared Table 3 candidate %o", (overrides, agent) => {
  const target = checkProfile({ ...profile, ...overrides });
  expect(matchBrowser(target, agent, 100)).toBe(true);
  expect(matchBrowser(target, agent, 99)).toBe(false);
  expect(matchBrowser(target, agent, 200)).toBe(false);
  expect(() => checkProfile({ ...target, major: target.major + 1 })).toThrow();
  expect(() => checkProfile({ ...target, hardware: "Unknown" })).toThrow();
  expect(() => checkProfile({ ...target, systemVersion: "99" })).toThrow();
});

it("refuses ambiguous clients and never infers a port from a failed table match", () => {
  for (const agent of [win + " Edg/148", win + " OPR/99", win.replace("Windows NT", "Android"),
    win.replace("Chrome", "HeadlessChrome"), win.replace("150.", "151."), "unknown"]) {
    expect(matchBrowser(profile, agent, 101)).toBe(false);
  }
  expect(checkProfile({ ...profile, basis: "port-candidate", system: "Linux" }).basis).toBe("port-candidate");
});

it("rejects malformed or extended profiles and binds the full target and program to the approval", () => {
  for (const change of [{ releaseKey: "x".repeat(43) }, { browser: ["Chrome"] }, { issued: 200 },
    { review: "" }, { sequence: 0 }, { expires: NaN }, { basis: "approved" }, { secret: "unexpected" }]) {
    expect(() => checkProfile({ ...profile, ...change })).toThrow();
  }
  const request = (p, app = "a", wasm = "b", commit = "c") =>
    releaseRequest(p, commit.repeat(40), app.repeat(64), wasm.repeat(64));
  const original = request(profile);
  expect(request(Object.fromEntries(Object.entries(profile).reverse()))).toBe(original);
  expect(original.split("\n")[0]).toBe("QRed public verification review v1");
  expect(JSON.parse(original.split("\n")[1])).toMatchObject({ scope: "evaluation-only", profile });
  expect(request({ ...profile, sequence: 2 })).not.toBe(original);
  expect(request(profile, "d")).not.toBe(original);
  expect(request(profile, "a", "d")).not.toBe(original);
  expect(request(profile, "a", "b", "d")).not.toBe(original);
});

it("rejects bytes that would change or ambiguously encode the signed approval", () => {
  const text = releaseRequest(profile, "c".repeat(40), "b".repeat(64), "a".repeat(64));
  const encode = s => new TextEncoder().encode(s);
  expect(parseRequest(encode(text)).profile).toEqual(profile);
  for (const invalid of ["\uFEFF" + text, text.replaceAll("\n", "\r\n"), text.trimEnd(), text + " ",
    text.replace('{"scope"', '{"scope":"anything","scope"'), text.replace(/"commit":"(c+)"/, '"commit":["$1"]')]) {
    expect(() => parseRequest(encode(invalid))).toThrow();
  }
});

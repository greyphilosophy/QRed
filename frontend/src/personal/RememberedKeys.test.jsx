/* @vitest-environment jsdom */
import { createHash } from "node:crypto";
import * as codec from "../byteCodec.js";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { computeKeyId } from "../sealSignature.js";
import { decodeSigningKey, generateSigningKeyPair } from "../signingKeys.js";
import { paddedDemoKeys, unpaddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { RememberKey, RememberedKeys } from "./RememberedKeys.jsx";
import { editRememberedKey, rememberKey, rememberedKey, rememberedKeyFor, rememberedKeys } from "./rememberedKeys.js";

const storageKey = "qred.remembered-keys.v1";
const { publicKey } = unpaddedDemoKeys;
const source = { provider: "did:web", host: "office.example", id: "did:web:office.example:sensitive#for-this-file" };
const click = name => fireEvent.click(screen.getByRole("button", { name }));
const label = value => fireEvent.change(screen.getByLabelText("Your label for this key"), { target: { value } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("requires affirmative opt-in with a label and persists only the key, label, date and source host", () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<RememberKey publicKey={paddedDemoKeys.publicKey} source={source} />);
  click("Remember this signing key");
  label("   ");
  click("Save key");
  expect(screen.getByRole("alert").textContent).toContain("label");
  label("Draft");
  click("Cancel");
  expect(localStorage.length).toBe(0);
  click("Remember this signing key");
  expect(screen.getByLabelText("Your label for this key").value).toBe("");
  label("  Home office  ");
  click("Save key");
  expect(screen.getByText("Home office")).toBeTruthy();
  const values = JSON.parse(localStorage.getItem(storageKey));
  expect(values).toEqual([{ label: "Home office", publicKey, savedAt: expect.any(String),
    provider: "did:web", host: "office.example" }]);
  expect(screen.getByText("office.example")).toBeTruthy();
  const other = render(<RememberKey publicKey={publicKey} />);
  expect(screen.queryByText("Remember this signing key")).toBeNull();
  expect(screen.getAllByText("Home office")).toHaveLength(2);
  other.unmount();
  click("Rename");
  label("Archives");
  click("Save label");
  expect(JSON.parse(localStorage.getItem(storageKey))).toEqual([{ ...values[0], label: "Archives" }]);
  click("Forget");
  click("Cancel");
  expect(rememberedKey(publicKey).label).toBe("Archives");
  click("Forget");
  click("Forget key");
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect(screen.queryByText("Archives")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([["3", "Ed25519"], ["7", "ML-DSA-44"], ["6", "ML-DSA-65"]])(
  "finds full v%s %s public keys by algorithm and computed digest, excluding account seals", async (version, algorithm) => {
    const pair = await generateSigningKeyPair(algorithm);
    rememberKey(pair.publicKey, "Test key");
    const key_id = await computeKeyId(pair.publicKey);
    expect(rememberedKeyFor({ version, key_id })).toMatchObject({ publicKey: pair.publicKey, algorithm,
      fingerprint: createHash("sha256").update(decodeSigningKey(pair.publicKey, "public")).digest("hex") });
    expect(rememberedKeyFor({ version: version === "3" ? "7" : "3", key_id })).toBeNull();
    expect(rememberedKeyFor({ version: "4", key_id })).toBeNull();
    expect(rememberedKeyFor({ version, key_id: key_id.slice(0, 8) })).toBeNull();
    expect(localStorage.getItem(storageKey)).not.toContain(pair.privateKey);
  }
);

it("allows managing private labels only after opening the list and shows a full fingerprint", async () => {
  rememberKey(publicKey, "Archives");
  render(<RememberedKeys />);
  expect(screen.queryByText("Archives")).toBeNull();
  fireEvent.click(screen.getByText("Remembered signing keys"));
  expect(await screen.findByText("Archives")).toBeTruthy();
  expect(screen.getByText(rememberedKey(publicKey).fingerprint)).toBeTruthy();
  click("Forget");
  click("Forget key");
  expect(screen.getByText("No signing keys saved in this browser.")).toBeTruthy();
});

it("holds no stale label after changes in another tab or a whole-profile clear", () => {
  rememberKey(publicKey, "Original");
  const stored = JSON.parse(localStorage.getItem(storageKey));
  const entry = rememberedKey(publicKey);
  render(<RememberKey publicKey={publicKey} savedOnly />);
  click("Rename");
  label("Uncommitted edit");
  act(() => {
    localStorage.setItem(storageKey, JSON.stringify([{ ...stored[0], label: "New label" }]));
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
  });
  expect(screen.getByText("New label")).toBeTruthy();
  expect(screen.queryByLabelText("Your label for this key")).toBeNull();
  expect(editRememberedKey(entry, null)).toContain("changed");
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
  });
  expect(screen.getByRole("status").textContent).toContain("no longer saved");
  expect(screen.queryByText("New label")).toBeNull();
  expect(screen.queryByText("Remember this signing key")).toBeNull();
});

it("rejects malformed, duplicate, oversized and extra data without using stored identifiers", () => {
  rememberKey(publicKey, "Archives", source);
  const [entry] = JSON.parse(localStorage.getItem(storageKey));
  expect(rememberKey(publicKey, "Different label")).toContain("already saved");
  expect(rememberedKey(publicKey).label).toBe("Archives");
  for (const change of [
    { key_id: "1234567890123456" }, { fingerprint: "from storage" }, { label: "\u202etest" }, { label: "" },
    { savedAt: "unknown" }, { publicKey: "A".repeat(43) }, { publicKey: paddedDemoKeys.publicKey },
    { publicKey: "QRed-ML-DSA-65-private:" + publicKey }, { provider: "GitHub" }, { host: "office.example/path" },
  ]) {
    localStorage.setItem(storageKey, JSON.stringify([{ ...entry, ...change }]));
    expect(rememberedKeys()).toEqual([]);
  }
  for (const raw of [
    JSON.stringify([entry, entry]), JSON.stringify(Array(65).fill(entry)),
    " ".repeat(256 * 1024) + JSON.stringify([entry]), "{",
  ]) {
    localStorage.setItem(storageKey, raw);
    expect(rememberedKeys()).toEqual([]);
  }
  localStorage.setItem(storageKey, JSON.stringify([null, entry]));
  expect(rememberedKeys()).toHaveLength(1);
});

it("withholds both full keys when their eight-byte IDs collide", async () => {
  const other = await generateSigningKeyPair();
  const renderHex = codec.bytesToHex;
  // Simulate an otherwise impractical collision without changing either full key.
  vi.spyOn(codec, "bytesToHex").mockImplementation(data => "0000000000000000" + renderHex(data).slice(16));
  rememberKey(publicKey, "First office");
  rememberKey(other.publicKey, "Another office");
  expect(rememberedKeys()).toHaveLength(2);
  expect(rememberedKeyFor({ version: "3", key_id: "0000000000000000" })).toBeNull();
});

it.each(["getItem", "setItem"])("shows a safe error when storage blocks %s", method => {
  vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw Error("private context"); });
  render(<RememberKey publicKey={publicKey} />);
  click("Remember this signing key");
  label("Archives");
  click("Save key");
  expect(screen.getByRole("alert").textContent).toContain("browser’s site storage");
  expect(document.body.textContent).not.toContain("private context");
  expect(rememberedKeys()).toEqual([]);
  expect(localStorage.length).toBe(0);
});

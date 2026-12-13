import { expect, it, vi } from "vitest";
import { createVerificationSession, collectionProgressMessage } from "./verificationSession.js";
import { createQRedSeals } from "../qredSealer.js";

const keys = { privateKey: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=", publicKey: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=" };
const seal = async content => (await createQRedSeals({ ...keys, content })).seals[0];
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

it.each(["All QR seals collected.", "All 2 pages collected.", "Seals collected for all 2 original pages."])(
  "retains the collection completion summary with exact-file proof: %s", message => {
    expect(collectionProgressMessage({ message }, { status: "matched" })).toBe(message);
  });

it.each(["original page", "6 original pages"])(
  "suppresses only acquisition guidance for matched proof and restores it for %s", pages => {
    const message = `All document seals collected. Now photograph the ${pages}.`;
    const progress = { message };
    expect(collectionProgressMessage(progress, { status: "matched" })).toBe("All document seals collected.");
    for (const proof of [null, { status: "invalid" }, { status: "untrusted" }]) {
      expect(collectionProgressMessage(progress, proof)).toBe(message);
    }
    expect(progress.message).toBe(message);
  });

it("retains collection warnings when suppressing exact-file acquisition guidance", () => {
  const message = "Mixed document pages. All document seals collected. Now photograph the original page. Signatures not verified.";
  expect(collectionProgressMessage({ message }, { status: "matched" }))
    .toBe("Mixed document pages. All document seals collected. Signatures not verified.");
});

it("does not restore results when verification finishes after clearing the collection", async () => {
  const session = createVerificationSession();
  session.add(await seal("Previous collection"));
  const pending = deferred();
  const verifying = session.verify("", () => pending.promise);
  session.clear();
  pending.resolve({ status: "VALID", content: "Previous collection" });
  await verifying;
  expect(session.getSnapshot()).toMatchObject({ seals: [], results: [], busy: false, session: 1, progress: null });
});

it("keeps the newest key check when an older successful check resolves later", async () => {
  const session = createVerificationSession();
  session.add(await seal("Key change"));
  const pending = deferred();
  const oldCheck = session.verify("old key", () => pending.promise);
  await session.verify("new key", async () => ({ status: "INVALID" }));
  pending.resolve({ status: "VALID" });
  await oldCheck;
  expect(session.getSnapshot().results[0].status).toBe("INVALID");
  expect(session.getSnapshot().busy).toBe(false);
});

it("deduplicates scans without cancelling a pending check, but new scans invalidate it", async () => {
  const session = createVerificationSession();
  const first = await seal("First"), second = await seal("Second");
  session.add(first);
  const verify = vi.fn(async () => ({ status: "VALID" }));
  const checking = session.verify("", verify);
  expect(session.add(first)).toBe(false);
  await checking;
  expect(session.getSnapshot().results).toHaveLength(1);
  const pending = deferred();
  const oldCheck = session.verify("", () => pending.promise);
  session.add(second);
  pending.resolve({ status: "VALID" });
  await oldCheck;
  expect(session.getSnapshot().results).toEqual([]);
  await session.verify(keys.publicKey);
  expect(session.getSnapshot().results.map(result => result.content)).toEqual(["First", "Second"]);
});

it("keeps other pages usable when one verifier fails", async () => {
  const session = createVerificationSession();
  const first = await seal("First"), second = await seal("Second");
  session.add([first, second]);
  await session.verify("", async seals => {
    if (seals[0] === first) throw new Error("Cannot read this record");
    return { status: "UNVERIFIED" };
  });
  expect(session.getSnapshot().results.map(result => result.status)).toEqual(["ERROR", "UNVERIFIED"]);
  expect(session.getSnapshot().results[0].error_message).toBe("Cannot read this record");
});

it("rechecks a change of key source but keeps the same selection and its review intact", async () => {
  const session = createVerificationSession();
  const pdfFileCheck = { hasSource: () => true, reverify: vi.fn() };
  await session.selectKey(keys.publicKey, { source: "demo", pdfFileCheck });
  await session.selectKey(keys.publicKey, { pdfFileCheck });
  expect(pdfFileCheck.reverify).toHaveBeenCalledTimes(2);
  const selected = session.getSnapshot();
  expect(selected.keyOrigin).toBe("selected");
  await session.selectKey(keys.publicKey, { pdfFileCheck });
  expect(session.getSnapshot()).toBe(selected);
  expect(pdfFileCheck.reverify).toHaveBeenCalledTimes(2);
});

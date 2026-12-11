/* @vitest-environment jsdom */
import { webcrypto } from "node:crypto";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { scanQrImage } from "../qr/scanQrImage.js";
import { createQRedSeals } from "../qredSealer.js";
import { readFixture, paddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { SealVerification, useSealVerification } from "../SealVerification.jsx";
import * as verifier from "./verify.js";

let text, gif;
beforeAll(async () => {
  gif = await loadImage(readFixture("w3c-birth-certificate", "example-1-qr.gif"));
  const { width, height } = gif;
  const ctx = createCanvas(width, height).getContext("2d");
  ctx.drawImage(gif, 0, 0);
  text = scanQrImage(ctx.getImageData(0, 0, width, height).data, width, height).data;
  expect(text).toMatch(/^VC1-R/);
});

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("copies the frame before the scanner releases it, even while the proof is pending", async () => {
  const { result } = renderHook(useSealVerification);
  const { width, height } = gif;
  const source = createCanvas(width, height);
  source.getContext("2d").drawImage(gif, 0, 0);
  const copy = createCanvas(width, height);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(copy.getContext("2d"));
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback =>
    callback(new Blob([copy.toBuffer("image/png")], { type: "image/png" })));
  await act(async () => {
    const pending = result.current.addSeal(text, source);
    source.width = source.height = 0;
    await pending;
  });
  expect(result.current.credential.frame.type).toBe("image/png");
  const pixels = copy.getContext("2d").getImageData(0, 0, width, height);
  expect(scanQrImage(pixels.data, width, height)?.data).toBe(text);
});

it("keeps issuer authority and revocation separate from a valid signature and the user's field decisions", async () => {
  const { result } = renderHook(useSealVerification);
  const view = render(<SealVerification verification={result.current} />);
  const requests = fetch.mock.calls.length;
  const persist = vi.spyOn(Storage.prototype, "setItem");
  await act(async () => result.current.addSeal(text));
  act(() => result.current.setScanning(false));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByText("Signature matches the key in this barcode.")).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  expect(screen.getByText("Check printed birth date")).toBeTruthy();
  expect(screen.queryByText("Seal details and recovered text")).toBeNull();
  expect(document.body.textContent).not.toContain(text);
  expect(result.current.seals).toEqual([]);
  expect(result.current.results).toEqual([]);

  const reading = () => within(view.container.querySelector(".review-reading"));
  const summary = () => fireEvent.click(screen.getByRole("button", { name: "Review summary" }));
  expect(reading().getByText("Date of birth")).toBeTruthy();
  expect(reading().getByText("2023-10-05")).toBeTruthy();
  fireEvent.click(reading().getByText("Difference found"));
  expect(reading().getByText("Name")).toBeTruthy();
  expect(reading().getByText("Tim Doe")).toBeTruthy();
  fireEvent.click(reading().getByText("No difference"));
  summary();
  expect(screen.getByText(/2 of 11 fields reviewed · 1 different/)).toBeTruthy();
  fireEvent.click(screen.getByText("Continue review"));
  fireEvent.click(screen.getByText("Previous"));
  fireEvent.click(screen.getByText("Previous"));
  expect(reading().getByText("Difference found").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(reading().getByText("Can't tell"));
  summary();
  expect(screen.getByText(/2 of 11 fields reviewed · 0 different · 1 uncertain/)).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(fetch.mock.calls).toHaveLength(requests);
  expect(persist).not.toHaveBeenCalled();

  // Even if the same QR is presented, decisions made about another sheet must be discarded.
  await act(async () => result.current.addSeal(text));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByText("0/11 reviewed")).toBeTruthy();
  expect(reading().getByText("Can't tell").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("Finish & clear"));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.queryByText("Tim Doe")).toBeNull();
  expect(result.current.credential).toBeNull();
});

it("keeps an existing QRed collection intact when a W3C code is scanned", async () => {
  const { seals } = await createQRedSeals({ content: "Fictional QRed page", ...paddedDemoKeys });
  const { result } = renderHook(useSealVerification);
  await act(async () => result.current.addSeal(seals[0]));
  await act(async () => result.current.addSeal(text));
  expect(result.current.seals).toEqual(seals);
  expect(result.current.credential).toBeNull();
  expect(result.current.notice).toContain("Finish and clear");
});

it("does not disclose invalid credential fields, raw QR data or internal errors", async () => {
  const { result } = renderHook(useSealVerification);
  vi.spyOn(verifier, "verifyBirthCredential")
    .mockResolvedValueOnce({ proofValid: false, fields: [{ id: "name", value: "Tim Doe" }] })
    .mockRejectedValueOnce(new Error(text));
  await act(async () => result.current.addSeal(text));
  const view = render(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("Signature check failed");
  expect(document.body.textContent).not.toContain("Tim Doe");
  expect(screen.queryByText("Check printed birth date")).toBeNull();
  await act(async () => result.current.addSeal(text));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("unsupported credential format");
  expect(document.body.textContent).not.toContain(text);
});

it.each([["expired", "has expired"], ["notYetValid", "in the future"]])(
  "warns about %s even with a matching signature", async (property, message) => {
    const { result } = renderHook(useSealVerification);
    vi.spyOn(verifier, "verifyBirthCredential").mockResolvedValueOnce({ proofValid: true, [property]: true, fields: [] });
    await act(async () => result.current.addSeal(text));
    render(<SealVerification verification={result.current} />);
    expect(screen.getByRole("alert").textContent).toContain(message);
  });

it.each(["pagehide", "photo", "new scan"])("ignores a signature result completed after %s", async action => {
  const { result } = renderHook(useSealVerification);
  const delayed = Promise.withResolvers();
  const verify = vi.spyOn(verifier, "verifyBirthCredential").mockReturnValueOnce(delayed.promise);
  let pending;
  act(() => { pending = result.current.addSeal(text); });
  await waitFor(() => expect(verify).toHaveBeenCalledOnce());
  if (action === "pagehide") act(() => window.dispatchEvent(new Event("pagehide")));
  if (action === "photo") act(() => result.current.beginPhotoCheck());
  if (action === "new scan") await act(async () => result.current.addSeal("VC1-R?"));
  await act(async () => {
    delayed.resolve({ proofValid: true, fields: [{ id: "name", value: "Tim Doe" }] });
    await pending;
  });
  if (action === "new scan") expect(result.current.credential.state).toBe("unsupported");
  else expect(result.current.credential).toBeNull();
});

it("withholds fields and issuer trust when the local list lacks the requested web key", async () => {
  const { result } = renderHook(useSealVerification);
  vi.spyOn(verifier, "verifyBirthCredential").mockResolvedValueOnce({
    proofValid: null, keyId: "did:web:records.example#one", issuer: "did:web:records.example",
  });
  await act(async () => result.current.addSeal(text));
  render(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("Signature unchecked");
  expect(screen.queryByText("Issuer recognized")).toBeNull();
  expect(screen.queryByText("Signed fields")).toBeNull();
});

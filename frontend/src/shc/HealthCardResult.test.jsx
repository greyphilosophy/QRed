/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { useSealVerification } from "../SealVerification.jsx";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import { verifyHealthCardFile, verifySmartHealthCard } from "./verify.js";

vi.mock("./verify.js", () => ({ verifyHealthCardFile: vi.fn(), verifySmartHealthCard: vi.fn() }));

// Fixtures for the UI boundary only. Signature and issuer checks run in verify.test.js.
const verified = {
  issuerName: "Fictional Clinic", issuerUrl: "https://clinic.example.test",
  snapshotTime: "2026-06-20T01:00:00Z", lastRetrieved: "2025-01-04T04:00:00Z",
  historical: true, sharedKey: true, validFrom: "2024-01-01T00:00:00Z", validUntil: null,
  fields: [{ label: "Given name", value: "Fictionalpatient" }],
};
const file = { name: "example.SMART-HEALTH-CARD", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
const first = "shc:/1/2/20", second = "shc:/2/2/21";

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function openFile(input = file) {
  fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  fireEvent.change(screen.getByLabelText(/Browse for a PDF/), { target: { files: [input] } });
}

it("identifies the offline source, shared and historical keys, and keeps signed health fields collapsed", async () => {
  verifyHealthCardFile.mockResolvedValue(verified);
  render(<App />);
  const requests = fetch.mock.calls.length;
  openFile();
  await screen.findByRole("heading", { name: "SMART Health Card signature verified" });
  const card = screen.getByRole("region", { name: "SMART Health Card" });
  expect(card.textContent).toContain(verified.issuerName);
  expect(card.textContent).toContain(verified.issuerUrl);
  expect(card.textContent).toContain("VCI Directory · Offline snapshot Jun 20, 2026");
  expect(card.textContent).toContain("Issuer keys last retrieved Jan 4, 2025");
  expect(card.textContent).toContain("Historical key");
  expect(card.textContent).toContain("Several issuer addresses use this key");
  expect(card.textContent).toContain("Current revocation status and holder identity were not checked");
  expect(card.querySelector("a")).toBeNull();
  const fields = screen.getByText("Signed fields").closest("details");
  expect(fields.open).toBe(false);
  expect(document.body.textContent).not.toContain("Fictionalpatient");
  expect(fetch).toHaveBeenCalledTimes(requests);
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  fireEvent.click(screen.getByText("Can I use it offline?"));
  fireEvent.click(screen.getByRole("button", { name: "Prepare for offline checking" }));
  const returnedFields = screen.getByText("Signed fields").closest("details");
  expect(returnedFields.open).toBe(false);
  fireEvent.click(returnedFields.querySelector("summary"));
  await screen.findByText("Fictionalpatient");
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  expect(document.body.textContent).not.toContain("Fictionalpatient");
});

it.each([
  ["unknown", "Issuer or signing key unavailable"],
  ["signature", "signature did not verify"],
  ["revoked", "revocations"],
  ["validity", "outside its validity period"],
  ["multiple", "one SMART Health Card"],
  ["format", "Could not verify"],
])("withholds content and error detail on %s", async (code, message) => {
  verifyHealthCardFile.mockRejectedValue(Object.assign(new Error(first), { code, ...verified }));
  render(<App />);
  openFile();
  expect((await screen.findByRole("alert")).textContent).toContain(message);
  expect(document.body.textContent).not.toContain(first);
  expect(document.body.textContent).not.toContain("Fictionalpatient");
  expect(document.body.textContent).not.toContain(verified.issuerName);
  expect(screen.queryByText("Signed fields")).toBeNull();
});

it("checks file size before reading and ignores a late read after clear", async () => {
  render(<App />);
  const arrayBuffer = vi.fn();
  openFile({ ...file, size: MAX_HEALTH_CARD_FILE_BYTES + 1, arrayBuffer });
  expect(arrayBuffer).not.toHaveBeenCalled();
  expect((await screen.findByRole("alert")).textContent).toContain("128 KiB");
  let finish;
  openFile({ name: "example", type: "application/smart-health-card", size: 4,
    arrayBuffer: () => new Promise(resolve => { finish = resolve; }) });
  expect(screen.getByText(/Checking the signature/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  await act(async () => finish(new ArrayBuffer(4)));
  expect(verifyHealthCardFile).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "SMART Health Card", hidden: true })).toBeNull();
});

it("collects unique parts across scans without adopting frames for OCR and drops conflicting parts", async () => {
  const { result } = renderHook(useSealVerification);
  const scan = codes => act(async () => result.current.addSeal(codes, document.createElement("canvas")));
  await scan(second);
  await scan(second);
  expect(result.current.healthCard).toEqual({ state: "collecting", received: 1, total: 2 });
  await scan("shc:/2/2/22");
  expect(result.current.healthCard).toEqual({ state: "error", code: "conflict" });
  await scan(first);
  expect(result.current.healthCard.state).toBe("collecting");
  expect(verifySmartHealthCard).not.toHaveBeenCalled();
  verifySmartHealthCard.mockResolvedValue(verified);
  await scan(second);
  expect(verifySmartHealthCard).toHaveBeenCalledWith([first, second]);
  expect(result.current.healthCard).toEqual({ state: "verified", result: verified });
  expect(result.current.paperCandidate).toBeNull();
  expect(result.current.scanImages.photos).toEqual([]);
  expect(result.current.seals).toEqual([]);
});

it("forgets partial scans and ignores a pending grouped scan when leaving the page", async () => {
  const { result } = renderHook(useSealVerification);
  await act(async () => result.current.addSeal(first));
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(result.current.healthCard).toBeNull();
  await act(async () => result.current.addSeal(second));
  expect(result.current.healthCard.state).toBe("collecting");
  let finish;
  verifySmartHealthCard.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  act(() => { void result.current.addSeal([second, first]); });
  expect(result.current.healthCard.state).toBe("checking");
  expect(verifySmartHealthCard).toHaveBeenCalledWith([second, first]);
  act(() => window.dispatchEvent(new Event("pagehide")));
  await act(async () => finish(verified));
  expect(result.current.healthCard).toBeNull();
});

const url = verified.issuerUrl + "/.well-known/jwks.json";
const online = { ...verified, lookup: { url } };
function missingKey(confirm) {
  const { issuerName, issuerUrl } = verified;
  return { code: "unknown", lookup: { issuerName, issuerUrl, url, confirm } };
}

it("offers only the listed destination, and declining never sends a request or opens the fields", async () => {
  const confirm = vi.fn();
  verifyHealthCardFile.mockRejectedValue(missingKey(confirm));
  render(<App />);
  openFile();
  const prompt = await screen.findByRole("region", { name: "Online key lookup" });
  expect(prompt.textContent).toContain("Signature unverified");
  expect(prompt.textContent).toContain(verified.issuerName);
  expect(prompt.textContent).toContain(url);
  expect(prompt.textContent).toContain("IP address");
  expect(prompt.textContent).toContain("Your card");
  expect(prompt.querySelector("a")).toBeNull();
  expect(screen.queryByText("Signed fields")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue offline" }));
  expect(screen.getByRole("alert").textContent).toContain("Issuer or signing key unavailable");
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByText("Signed fields")).toBeNull();
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
});

it("distinguishes an online issuer key from keys retrieved in the offline VCI snapshot", async () => {
  const confirm = vi.fn().mockResolvedValue(online);
  verifyHealthCardFile.mockRejectedValue(missingKey(confirm));
  render(<App />);
  openFile();
  const approve = await screen.findByRole("button", { name: "Look up key" });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(approve);
  await screen.findByRole("heading", { name: "SMART Health Card signature verified" });
  expect(confirm).toHaveBeenCalledTimes(1);
  const card = screen.getByRole("region", { name: "SMART Health Card" });
  expect(card.textContent).toContain("Key retrieved from the issuer’s website");
  expect(card.textContent).toContain(url);
  expect(card.textContent).toContain("The VCI Directory lists this issuer. Its Jun 20, 2026 entry did not include this key.");
  expect(card.textContent).not.toContain("Issuer keys last retrieved");
  expect(card.textContent).not.toContain("Historical key");
  expect(card.textContent).not.toContain("Fictionalpatient");
  fireEvent.click(screen.getByText("Signed fields"));
  await screen.findByText("Fictionalpatient");
});

it.each([["lookup", "Could not verify the signing key online"], ["signature", "signature did not verify"]])(
  "withholds fields and raw response on %s failure after approval", async (code, message) => {
    const confirm = vi.fn().mockRejectedValue({ code, message: "Fictionalpatient" });
    verifyHealthCardFile.mockRejectedValue(missingKey(confirm));
    render(<App />);
    openFile();
    fireEvent.click(await screen.findByRole("button", { name: "Look up key" }));
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(document.body.textContent).not.toContain("Fictionalpatient");
    expect(screen.queryByText("Signed fields")).toBeNull();
    expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
  });

it.each(["cancel", "replace", "clear", "navigate", "unmount"])(
  "aborts an approved request and ignores a late reply after %s", async action => {
    let finish;
    const confirm = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    verifyHealthCardFile.mockRejectedValueOnce(missingKey(confirm)).mockRejectedValueOnce({ code: "format" });
    const { unmount } = render(<App />);
    openFile();
    fireEvent.click(await screen.findByRole("button", { name: "Look up key" }));
    const { signal } = confirm.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Looking up…" }).disabled).toBe(true);
    expect(screen.queryByText("Signed fields")).toBeNull();
    if (action === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel lookup" }));
    if (action === "replace") openFile();
    if (action === "clear") fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
    if (action === "navigate") fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
    if (action === "unmount") unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => finish(online));
    if (action === "replace") expect(screen.getByRole("alert").textContent).toContain("Could not verify");
    if (action === "cancel") expect(screen.getByRole("alert").textContent).toContain("Issuer or signing key unavailable");
    expect(screen.queryByText("Signed fields")).toBeNull();
    expect(document.body.textContent).not.toContain("SMART Health Card signature verified");
  });

it("never carries consent or a pending QR lookup across document replacement", async () => {
  const confirm = vi.fn();
  verifySmartHealthCard.mockRejectedValueOnce(missingKey(confirm));
  const { result } = renderHook(useSealVerification);
  await act(async () => result.current.addSeal([first, second]));
  const prompt = result.current.healthCard;
  expect(prompt.state).toBe("missing-key");
  await act(async () => result.current.addSeal(first));
  await act(async () => prompt.onLookup());
  expect(confirm).not.toHaveBeenCalled();
  expect(result.current.healthCard.state).toBe("collecting");
});

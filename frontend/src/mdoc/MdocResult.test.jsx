/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { MAX_MDOC_BYTES, verifyMdoc } from "./verify.js";
import { requestMdocAgeProof, supportsMdocWallet } from "./wallet.js";

vi.mock("./verify.js", () => ({ MAX_MDOC_BYTES: 1024 * 1024, verifyMdoc: vi.fn() }));
vi.mock("./wallet.js", () => ({ supportsMdocWallet: vi.fn(), requestMdocAgeProof: vi.fn() }));

const result = {
  docType: "org.iso.18013.5.1.mDL",
  fields: [{ namespace: "org.iso.18013.5.1", identifier: "age_over_18", value: "false", typedValue: false }],
  validFrom: "2025-01-01T00:00:00Z", validUntil: "2027-01-01T00:00:00Z",
  issuerTrusted: false, issuerName: null, deviceAuthenticated: false,
};

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function openFile(file) {
  fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  fireEvent.change(screen.getByLabelText(/Browse for a PDF/), { target: { files: [file] } });
}

it("rejects an oversized .mdoc from the ordinary picker before reading its bytes", async () => {
  render(<App />);
  const file = { name: "fictional.mdoc", size: MAX_MDOC_BYTES + 1, arrayBuffer: vi.fn() };
  openFile(file);
  expect(file.arrayBuffer).not.toHaveBeenCalled();
  expect(verifyMdoc).not.toHaveBeenCalled();
  expect((await screen.findByRole("alert")).textContent).toContain("1 MiB");
  expect(screen.queryByText("Disclosed fields")).toBeNull();
});

it("releases a pending import on clear and ignores its late read", async () => {
  render(<App />);
  let finish;
  const file = { name: "presentation", type: "application/cbor", size: 5,
    arrayBuffer: () => new Promise(resolve => { finish = resolve; }) };
  openFile(file);
  expect(screen.getByText(/Checking the signed file/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear", exact: true }));
  await act(async () => finish(new ArrayBuffer(5)));
  expect(verifyMdoc).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "ISO mdoc check", hidden: true })).toBeNull();
});

it("preserves an unchecked holder outcome for file imports with a valid issuer signature", async () => {
  verifyMdoc.mockResolvedValue(result);
  render(<App />);
  openFile({ name: "birth.CBOR", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByRole("heading", { name: "Issuer signature verified" });
  expect(screen.getByText("Issuer authority unknown")).toBeTruthy();
  expect(screen.getByText(/Holder binding was not checked/)).toBeTruthy();
  expect(screen.queryByText(/wallet proved possession/)).toBeNull();
  expect(requestMdocAgeProof).not.toHaveBeenCalled();
});

it.each([true, false])("checks the requested wallet age claim and gates device authentication (proof %s)", async valid => {
  supportsMdocWallet.mockReturnValue(true);
  requestMdocAgeProof.mockResolvedValue({ ...result, deviceAuthenticated: valid });
  render(<App />);
  const button = screen.getByRole("button", { name: "Check age 18+ with wallet" });
  expect(requestMdocAgeProof).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(requestMdocAgeProof).toHaveBeenCalledOnce();
  if (valid) {
    await screen.findByRole("heading", { name: "Issuer signature verified" });
    expect(screen.getByText("Age 18 or older").parentElement.textContent).toContain("No");
    expect(screen.getByText(/wallet proved possession/)).toBeTruthy();
    expect(screen.getByText("Issuer authority unknown")).toBeTruthy();
  } else {
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Age 18 or older")).toBeNull();
    expect(screen.queryByText(/wallet proved possession/)).toBeNull();
  }
});

it.each(["Finish & clear", "Back"])("cancels an outstanding wallet request on %s and ignores a late response", async action => {
  supportsMdocWallet.mockReturnValue(true);
  let respond;
  requestMdocAgeProof.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Check age 18+ with wallet" }));
  const [{ signal }] = requestMdocAgeProof.mock.calls[0];
  fireEvent.click(screen.getByRole("button", { name: action, exact: true }));
  await screen.findByRole("heading", { name: "Check document", exact: true });
  expect(screen.queryByRole("button", { name: "Return to document check" })).toBeNull();
  expect(signal.aborted).toBe(true);
  await act(async () => respond({ ...result, deviceAuthenticated: true }));
  expect(screen.queryByText(/wallet proved possession/)).toBeNull();
  expect(screen.queryByText("age_over_18")).toBeNull();
});

/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { LicenseImage } from "./LicenseImage.jsx";
import { stateAuthorities, trustRelease } from "./mobileTrustData.js";
import { RevokedSignerError } from "./signerRevocation.js";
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
const issuerSource = {
  certificateSha256: "ab".repeat(32),
  provider: "Universal Verify", version: "0.0.1", source: "https://issuer.example.test",
  publishedAt: "2025-01-02T00:03:00Z", checkedAt: "2025-02-03T23:59:00Z",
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

it("reports the offline list used for a recognized issuer separately from the credential check", async () => {
  verifyMdoc.mockResolvedValue({ ...result, issuerTrusted: true, issuerName: "Example DMV", issuerSource });
  render(<App />);
  const requests = fetch.mock.calls.length;
  openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByText("Recognized issuer");
  const check = screen.getByRole("region", { name: "ISO mdoc check" });
  expect(check.textContent).toContain("Example DMV");
  expect(check.textContent).toContain("Universal Verify v0.0.1");
  expect(check.textContent).toContain("Published Jan 2, 2025");
  expect(check.textContent).toContain("Checked for this QRed release Feb 3, 2025");
  expect(check.textContent).toContain("Holder binding was not checked");
  expect(check.textContent).toContain("Signer certificate revocation and individual credential status were not checked");
  expect(check.textContent).toContain(issuerSource.source);
  expect(check.textContent).toContain(issuerSource.certificateSha256);
  expect(check.querySelector(`a[href="${issuerSource.source}"]`)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it("distinguishes the state publication month from the offline certificate check date", async () => {
  const state = stateAuthorities.find(row => row.province === "US-CO");
  const source = { ...state, provider: state.issuer, publishedMonth: "2026-07", checkedAt: "2026-09-15T23:59:00Z" };
  verifyMdoc.mockResolvedValue({ ...result, issuerTrusted: true, issuerName: state.issuer, issuerSource: source });
  render(<App />);
  const requests = fetch.mock.calls.length;
  openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByText("Recognized issuer");
  const check = screen.getByRole("region", { name: "ISO mdoc check" });
  expect(check.textContent).toContain("Published July 2026");
  expect(check.textContent).toContain("Checked for this QRed release Sep 15, 2026");
  expect(check.textContent).toContain(state.source);
  expect(check.textContent).toContain(state.sha256);
  expect(check.textContent).not.toContain("Universal Verify");
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it.each([
  { issuerTrusted: false, issuerSource },
  { issuerTrusted: true, issuerSource: null },
])("does not credit an offline list without a trusted match (issuerTrusted=$issuerTrusted)", async trust => {
  verifyMdoc.mockResolvedValue({ ...result, ...trust, issuerName: "Example DMV" });
  render(<App />);
  openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByRole("heading", { name: "Issuer signature verified" });
  const check = screen.getByRole("region", { name: "ISO mdoc check" });
  expect(check.textContent).not.toContain("Universal Verify");
  expect(check.textContent).not.toContain("Checked for this QRed release");
});

it("identifies the exact bundled issuer list and its license in About QRed without a lookup", () => {
  render(<App />);
  const requests = fetch.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  const summary = screen.getByText("Offline issuer list for mobile licenses");
  fireEvent.click(summary);
  const details = summary.closest("details");
  expect(details.textContent).toContain(`Universal Verify v${trustRelease.version}`);
  expect([...details.querySelectorAll("time")].map(time => time.dateTime))
    .toEqual([trustRelease.publishedAt, trustRelease.checkedAt]);
  expect(details.textContent).toContain(trustRelease.sha256);
  for (const path of ["trust-list.json", "release.json", "LICENSE.txt"]) {
    expect(details.querySelector(`a[href="/registry/universal-verify/${path}"]`)).toBeTruthy();
  }
  const publisher = screen.getByRole("link", { name: "Publisher on GitHub" });
  expect(publisher.href).toBe("https://github.com/universal-verify/trust-list");
  expect(publisher.rel).toContain("noreferrer");
  expect(fetch).toHaveBeenCalledTimes(requests);
});

function startWalletCheck() {
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  fireEvent.click(screen.getByText("Wallet age check (experimental)"));
  expect(requestMdocAgeProof).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check age 18+ with wallet" }));
}

it("warns before replacing a document check and preserves it when leaving About", async () => {
  supportsMdocWallet.mockReturnValue(true);
  verifyMdoc.mockResolvedValue(result);
  render(<App />);
  openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByRole("heading", { name: "Issuer signature verified" });
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  fireEvent.click(screen.getByText("Wallet age check (experimental)"));
  expect(screen.getByText(/clears your current document check/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
  await screen.findByRole("heading", { name: "Issuer signature verified" });
  expect(requestMdocAgeProof).not.toHaveBeenCalled();
});

it("omits the wallet option from About on unsupported browsers", () => {
  supportsMdocWallet.mockReturnValue(false);
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  expect(screen.queryByText(/wallet age check/i)).toBeNull();
  expect(screen.queryByText("Check age 18+ with wallet")).toBeNull();
});

it.each([true, false])("checks the requested wallet age claim from About and gates device authentication (proof %s)", async valid => {
  supportsMdocWallet.mockReturnValue(true);
  requestMdocAgeProof.mockResolvedValue({ ...result, deviceAuthenticated: valid });
  render(<App />);
  expect(screen.queryByRole("button", { name: /wallet/i })).toBeNull();
  startWalletCheck();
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
  startWalletCheck();
  const [{ signal }] = requestMdocAgeProof.mock.calls[0];
  fireEvent.click(screen.getByRole("button", { name: action, exact: true }));
  if (action === "Back") {
    await screen.findByRole("heading", { name: "What is QRed?" });
    expect(signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
  }
  await screen.findByRole("heading", { name: "Check document", exact: true });
  expect(screen.queryByRole("button", { name: "Return to document check" })).toBeNull();
  expect(signal.aborted).toBe(true);
  await act(async () => respond({ ...result, deviceAuthenticated: true }));
  expect(screen.queryByText(/wallet proved possession/)).toBeNull();
  expect(screen.queryByText("age_over_18")).toBeNull();
});

const list = {
  issuer: "Fictional IACA", source: "https://issuer.example.test/mobile.crl",
  thisUpdate: "2026-05-01T12:00:00Z", nextUpdate: "2026-06-15T12:00:00Z",
};

it.each([
  ["unlisted", "not on the saved revocation list"],
  ["future", "dated in the future"],
  ["stale", "out of date"],
])("distinguishes signer certificate status (%s) from individual credential status", async (status, message) => {
  verifyMdoc.mockResolvedValue({ ...result, issuerTrusted: true, issuerName: "Example DMV", issuerSource,
    revocation: { ...list, status } });
  render(<App />);
  const requests = fetch.mock.calls.length;
  openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  await screen.findByText("Recognized issuer");
  const check = screen.getByRole("region", { name: "ISO mdoc check" });
  expect(check.textContent).toContain(message);
  expect(check.textContent.includes("Signer certificate status is unknown")).toBe(status !== "unlisted");
  expect(check.textContent).toContain("Individual credential status was not checked");
  expect(check.textContent).not.toContain("Signer certificate revocation and individual credential status were not checked");
  expect(check.textContent).toContain(list.issuer);
  expect(check.textContent).toContain(list.source);
  expect(check.querySelector('a[href="' + list.source + '"]')).toBeNull();
  expect(check.querySelector('time[datetime="' + list.thisUpdate + '"]')).toBeTruthy();
  expect(check.querySelector('time[datetime="' + list.nextUpdate + '"]')).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it.each(["file", "wallet"])("withholds all fields on a revoked signer from a %s", async mode => {
  supportsMdocWallet.mockReturnValue(true);
  const error = new RevokedSignerError({ ...list, status: "revoked" });
  verifyMdoc.mockRejectedValue(error);
  requestMdocAgeProof.mockRejectedValue(error);
  render(<App />);
  const requests = fetch.mock.calls.length;
  if (mode === "wallet") startWalletCheck();
  else openFile({ name: "example.mdoc", size: 5, arrayBuffer: async () => new ArrayBuffer(5) });
  expect((await screen.findByRole("alert")).textContent).toContain("Signer certificate revoked");
  const check = screen.getByRole("region", { name: "ISO mdoc check" });
  expect(check.textContent).toContain(list.issuer);
  expect(check.textContent).toContain("May 1, 2026");
  expect(check.textContent).toContain("Individual credential status was not checked");
  expect(check.textContent).not.toMatch(/Age 18 or older|Recognized issuer|Issuer signature verified|Disclosed fields|Compare with paper/);
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it("limits signed image previews to bounded JPEGs and releases the local URL", () => {
  const createObjectURL = vi.fn(() => "blob:local-preview"), revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  const preview = bytes => <LicenseImage label="Portrait" bytes={Uint8Array.from(bytes)} />;
  const header = [0xff, 0xd8, 0xff, 0xc0, 0, 8, 8];
  const { rerender, unmount } = render(preview([0x3c, 0x73, 0x76, 0x67]));
  expect(screen.getByText(/Preview unavailable/)).toBeTruthy();
  rerender(preview([...header, 10, 0, 10, 0, 1]));
  rerender(preview([...header, 0, 20, 17, 0, 1]));
  rerender(preview([...header, 0, 20]));
  expect(createObjectURL).not.toHaveBeenCalled();
  rerender(preview([...header, 0, 20, 0, 30, 1]));
  expect(screen.getByRole("img", { name: "Portrait from the signed license" }).src).toBe("blob:local-preview");
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByText(/Preview unavailable/)).toBeTruthy();
  unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-preview");
});

/* @vitest-environment jsdom */
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PdfSealForm } from "./PdfSealForm.jsx";
import { prepareAccountPdfSeal, sealPdfInBrowser } from "./pdfClientSeal.js";
import { beginAccountSignIn, finishAccountSignIn, attestPagesWithAccount } from "./accountSealing.js";

vi.mock("./pdfClientSeal.js", () => ({ prepareAccountPdfSeal: vi.fn(), sealPdfInBrowser: vi.fn() }));
vi.mock("./accountSealing.js", () => ({
  accountSealingAvailable: true,
  prepareAccountSignIn: vi.fn(pages => (provider, options) => beginAccountSignIn(provider, pages, options)),
  beginAccountSignIn: vi.fn(), finishAccountSignIn: vi.fn(), attestPagesWithAccount: vi.fn(),
  checkAccountSignInStatus: vi.fn(),
}));
vi.mock("./pdf/loadPdfTools.js", () => ({
  PdfToolsLoadError: class extends Error {},
  loadPdfTools: async () => ({
    openEditorPreview: async () => ({
      pageCount: 3,
      render: async () => ({ width: 612, height: 792, suggestions: [] }),
      close: async () => {},
    }),
  }),
}));

const button = name => screen.getByRole("button", { name });
const google = () => screen.findByRole("link", { name: "Sign in with Google" });
const choice = () => screen.findByRole("combobox", { name: "Seal on this page" });
const setMode = async value => fireEvent.change(await choice(), { target: { value } });
const upload = () => {
  const file = new File(["%PDF-1.4"], "packet.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [file] } });
  return file;
};
const problem = () => Object.assign(new Error("Check page layouts."), {
  pageProblems: [
    { pageNumber: 2, reason: "The watermark could not be recovered." },
    { pageNumber: 3, reason: "This QR would cover text." },
  ],
});
const completed = { blob: new Blob(["finished"]), sealResult: {} };
const pages = [{ content: "Invoice" }, { content: "Receipt" }, { content: "Confirmation" }];
const finish = vi.fn();

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ google: true }) })));
  let counter = 0;
  beginAccountSignIn.mockImplementation(async provider => ({
    provider, startedAt: Date.now(), authorize_url: "https://accounts.google.com/?attempt=" + (++counter),
  }));
  attestPagesWithAccount.mockImplementation(async (_provider, _pages, options) => options.complete([], { finalizePdf: vi.fn() }));
  finish.mockResolvedValue(completed);
  prepareAccountPdfSeal.mockResolvedValue({ pages, finish });
  sealPdfInBrowser.mockResolvedValue(completed);
  URL.createObjectURL = vi.fn(() => "blob:finished");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<PdfSealForm />);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function offline() {
  fireEvent.click(button("Private key (offline)"));
  fireEvent.change(screen.getByLabelText("Private Key"), {
    target: { value: "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=" },
  });
  return upload();
}

it.each(["did:web:issuer.example#one", "github:Example", "gitlab:Example"])("validates %s offline when sealing", async issuerDid => {
  expect(screen.queryByLabelText("Public key identifier (optional)")).toBeNull();
  offline();
  const input = screen.getByLabelText("Public key identifier (optional)");
  expect(input.value).toBe("");
  for (const value of ["https://issuer.example/did.json", "did:future:records:1a#signing", "github:", "gitlab:org/project"]) {
    fireEvent.change(input, { target: { value } });
    expect(button("Seal and save PDF").disabled).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");
  }
  fireEvent.change(input, { target: { value: issuerDid } });
  if (!issuerDid.startsWith("did:")) {
    expect(screen.getByText(/Older QRed versions/).textContent).toContain("signing only");
  }
  fireEvent.click(button("Seal and save PDF"));
  await screen.findByText(/Download started/);
  expect(sealPdfInBrowser).toHaveBeenCalledWith(expect.objectContaining({ issuerDid }));
  expect(fetch).not.toHaveBeenCalled();
});

it("clears the optional public identifier when the signing key changes", () => {
  offline();
  const input = screen.getByLabelText("Public key identifier (optional)");
  fireEvent.change(input, { target: { value: "did:web:issuer.example#one" } });
  fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: "A".repeat(43) } });
  expect(input.value).toBe("");
});

it("preserves manual overrides but requires repair when the actual signing key needs multiple codes", async () => {
  offline();
  await screen.findByText("Signing with Ed25519.");
  const chooseNextKey = value => fireEvent.change(screen.getByLabelText("New key algorithm"), { target: { value } });
  chooseNextKey("ML-DSA-65");
  fireEvent.click(button("Edit page layouts"));
  await screen.findByRole("img", { name: "Original page 1" });
  expect(screen.getByRole("option", { name: "Place a visible QR" }).disabled).toBe(false);
  fireEvent.click(button("Page 2"));
  await screen.findByRole("img", { name: "Original page 2" });
  await setMode("visible");
  fireEvent.click(button("Page 3"));
  await screen.findByRole("img", { name: "Original page 3" });
  await setMode("pale");
  fireEvent.click(button("Apply layouts"));

  const useKey = async profile => {
    fireEvent.change(screen.getByLabelText("Private Key"), {
      target: { value: `QRed-${profile}-private:${"A".repeat(43)}` },
    });
    await screen.findByText(`Signing with ${profile}.`);
  };
  await useKey("ML-DSA-65");
  chooseNextKey("ML-DSA-44");
  expect(button("Seal and save PDF").disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toMatch(/ML-DSA-65.*2, 3/);
  fireEvent.click(button("Edit pages 2, 3"));
  expect((await choice()).value).toBe("visible");
  expect(button("Apply layouts").disabled).toBe(true);
  await setMode("seal-sheets");
  expect(button("Apply layouts").disabled).toBe(true);
  fireEvent.click(button("Cancel"));

  await useKey("ML-DSA-44");
  expect(button("Seal and save PDF").disabled).toBe(false);
  fireEvent.click(button("Edit page layouts"));
  expect((await choice()).value).toBe("");
  fireEvent.click(button("Page 2, custom layout"));
  expect((await choice()).value).toBe("visible");
  fireEvent.click(button("Cancel"));

  await useKey("ML-DSA-65");
  fireEvent.click(button("Edit page layouts"));
  await setMode("seal-sheets");
  fireEvent.click(button("Go to page 3"));
  await setMode("");
  fireEvent.click(button("Apply layouts"));
  fireEvent.click(button("Seal and save PDF"));
  await screen.findByText(/Download started/);
  expect(sealPdfInBrowser).toHaveBeenCalledOnce();
  expect(sealPdfInBrowser.mock.lastCall[0].pageLayouts).toEqual({ 2: { mode: "seal-sheets" } });
  expect(fetch).not.toHaveBeenCalled();
});

it("retries the failed pages with the new draft, previous choices and same private preparation cache", async () => {
  const file = offline();
  fireEvent.click(button("Edit page layouts"));
  await setMode("legal-footer");
  fireEvent.click(button("Page 2"));
  await screen.findByRole("img", { name: "Original page 2" });
  await setMode("pale");
  fireEvent.change(screen.getByLabelText("Left (pt)"), { target: { value: "82" } });
  fireEvent.click(button("Apply layouts"));
  sealPdfInBrowser.mockRejectedValueOnce(problem());
  fireEvent.click(button("Seal and save PDF"));
  await screen.findByText("The watermark could not be recovered.");
  expect(screen.getByText("Page 2 failed to seal")).toBeTruthy();
  expect((await screen.findByLabelText("Left (pt)")).value).toBe("82");
  await setMode("seal-sheets");
  fireEvent.click(button("Next problem"));
  expect(screen.getByText("This QR would cover text.")).toBeTruthy();
  await setMode("watermark");
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  fireEvent.click(button("Retry"));
  await screen.findByText(/Download started/);
  const [initial, retry] = sealPdfInBrowser.mock.calls.map(([args]) => args);
  expect(initial.pageLayouts).toMatchObject({ 1: { mode: "legal-footer" }, 2: { mode: "pale", box: { x: 82 } } });
  expect(retry.pageLayouts).toEqual({ 1: { mode: "legal-footer" }, 2: { mode: "seal-sheets" }, 3: { mode: "watermark" } });
  expect(retry.file).toBe(file);
  expect(retry.preparationCache).toBeTruthy();
  expect(retry.preparationCache).toBe(initial.preparationCache);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it("does not restore the editor on a late placement failure after cancelling a private attempt", async () => {
  let reject;
  sealPdfInBrowser.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  offline();
  fireEvent.click(button("Seal and save PDF"));
  await waitFor(() => expect(reject).toBeTruthy());
  fireEvent.click(button("Cancel sealing"));
  await act(async () => reject(problem()));
  expect(screen.getByText("Sealing cancelled.")).toBeTruthy();
  expect(screen.queryByText("Page 2 failed to seal")).toBeNull();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it("discards edits on cancel, retains overrides across default changes and clears them for another PDF with the same name", async () => {
  offline();
  fireEvent.click(button("Edit page layouts"));
  await setMode("watermark");
  fireEvent.click(button("Apply layouts"));
  fireEvent.click(button("Edit page layouts"));
  await setMode("seal-sheets");
  fireEvent.click(button("Cancel"));
  fireEvent.click(button("Change layout"));
  fireEvent.click(screen.getByRole("radio", { name: "Separate seal pages" }));
  fireEvent.click(button("Use this layout"));
  fireEvent.click(button("Seal and save PDF"));
  await screen.findByText(/Download started/);
  const initial = sealPdfInBrowser.mock.calls[0][0];
  expect(initial.pageLayouts).toEqual({ 1: { mode: "watermark" } });
  expect(initial.pageScalingStrategy).toBe("seal-sheets");
  fireEvent.click(button("Remove PDF"));
  expect(screen.queryByText("Edit page layouts")).toBeNull();
  upload();
  fireEvent.click(button("Seal and save PDF"));
  await screen.findByText(/Download started/);
  const next = sealPdfInBrowser.mock.calls[1][0];
  expect(next.preparationCache).not.toBe(initial.preparationCache);
  expect(next.pageLayouts).toEqual({});
});

it("revokes the old authorization when editing and only prepares the committed placements", async () => {
  const file = upload();
  const previousHref = (await google()).href;
  fireEvent.click(button("Edit page layouts"));
  await setMode("watermark");
  expect(finishAccountSignIn).toHaveBeenCalledOnce();
  expect(screen.queryByRole("link", { name: "Sign in with Google" })).toBeNull();
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  fireEvent.click(button("Apply layouts"));
  expect((await google()).href).not.toBe(previousHref);
  expect(prepareAccountPdfSeal).toHaveBeenLastCalledWith(expect.objectContaining({
    file, pageLayouts: { 1: { mode: "watermark" } },
  }));
  expect(attestPagesWithAccount).not.toHaveBeenCalled();
});

it.each(["preparation", "signing"])("opens account %s failures for repair and requires a fresh sign-in", async stage => {
  if (stage === "preparation") prepareAccountPdfSeal.mockRejectedValueOnce(problem());
  else finish.mockRejectedValueOnce(problem());
  upload();
  if (stage === "signing") fireEvent.click(await google());
  await screen.findByText("Page 2 failed to seal");
  await setMode("seal-sheets");
  fireEvent.click(button("Next problem"));
  await setMode("legal-footer");
  fireEvent.click(button("Prepare sign-in again"));
  const link = await google();
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
  const [first, next] = prepareAccountPdfSeal.mock.calls.map(([args]) => args);
  expect(next.pageLayouts).toEqual({ 2: { mode: "seal-sheets" }, 3: { mode: "legal-footer" } });
  expect(next.preparationCache).toBe(first.preparationCache);
  expect(attestPagesWithAccount).toHaveBeenCalledTimes(stage === "signing" ? 1 : 0);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  fireEvent.click(link);
  await screen.findByText(/Download started/);
  expect(attestPagesWithAccount.mock.lastCall[2].preparedSession.authorize_url).toBe(link.href);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
});

it("does not re-open a cancelled preparation failure or resume it without a user action", async () => {
  prepareAccountPdfSeal.mockRejectedValueOnce(problem());
  upload();
  await screen.findByText("Page 2 failed to seal");
  fireEvent.click(button("Cancel"));
  expect(button("Prepare sign-in again")).toBeTruthy();
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  expect(beginAccountSignIn).not.toHaveBeenCalled();
});

it("ignores obsolete failures after replacing the file during account preparation", async () => {
  let reject;
  prepareAccountPdfSeal.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  upload();
  await waitFor(() => expect(reject).toBeTruthy());
  fireEvent.click(button("Remove PDF"));
  upload();
  const link = await google();
  await act(async () => reject(problem()));
  expect(await google()).toBe(link);
  expect(screen.queryByText("Page 2 failed to seal")).toBeNull();
});

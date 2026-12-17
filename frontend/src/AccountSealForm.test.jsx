/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PdfSealForm } from "./PdfSealForm.jsx";
import { sealPdfInBrowser, prepareAccountPdfSeal } from "./pdfClientSeal.js";
import { prepareAccountSignIn, beginAccountSignIn, finishAccountSignIn, checkAccountSignInStatus, attestPagesWithAccount } from "./accountSealing.js";
import { AUTH_PROVIDERS } from "./authProviders.js";

vi.mock("./pdfClientSeal.js", () => ({
  sealPdfInBrowser: vi.fn(),
  prepareAccountPdfSeal: vi.fn(),
}));
vi.mock("./accountSealing.js", () => ({
  accountSealingAvailable: true,
  prepareAccountSignIn: vi.fn(pages => (provider, options) => beginAccountSignIn(provider, pages, options)),
  beginAccountSignIn: vi.fn(), finishAccountSignIn: vi.fn(),
  checkAccountSignInStatus: vi.fn(), attestPagesWithAccount: vi.fn(),
}));

const urls = {
  google: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=opaque",
  amazon: "https://www.amazon.com/ap/oa?state=opaque",
};
const session = provider => ({
  id: "server-session-" + provider, secret: "private-session-secret",
  provider, authorize_url: urls[provider], salts: [], commitments: [], startedAt: Date.now(),
});
const pages = [{ content: "private page text", metadata: { pdf: true, page_number: 1, page_count: 1 } }];
const finalizePdf = vi.fn();
const completeAccount = (receipts, options) => options.complete(receipts, { finalizePdf });
const upload = () => fireEvent.change(screen.getByLabelText("Open PDF"), {
  target: { files: [new File(["pdf"], "source.pdf", { type: "application/pdf" })] },
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  delete window.__lastSealResult;
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true, json: async () => ({ google: true, microsoft: true, amazon: true }),
  })));
  prepareAccountSignIn.mockClear();
  beginAccountSignIn.mockReset().mockImplementation(async provider => session(provider));
  finishAccountSignIn.mockReset().mockResolvedValue();
  checkAccountSignInStatus.mockReset().mockResolvedValue({ status: "pending" });
  finalizePdf.mockReset().mockResolvedValue({ signature: "final-file-signature" });
  attestPagesWithAccount.mockReset().mockImplementation(async (_provider, _pages, options) => completeAccount([{}], options));
  sealPdfInBrowser.mockReset().mockResolvedValue({ blob: new Blob(["sealed"]), sealResult: {} });
  prepareAccountPdfSeal.mockReset().mockImplementation(async () => ({
    pages,
    finish: vi.fn().mockResolvedValue({
      blob: new Blob(["sealed"]), sealResult: {}, flattenedFieldCount: 1, footerPages: [2],
      footerReasons: { 2: "The watermark did not fit." },
    }),
  }));
  URL.createObjectURL = vi.fn(() => "blob:sealed");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.__lastSealResult;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows only essential pre-sign-in disclosures and keeps technical explanations collapsed", async () => {
  render(<PdfSealForm />);
  expect(screen.getByText("Your PDF stays on this device.")).toBeTruthy();
  expect(screen.getByText(/Account sealing sends page and finished-file fingerprints to QRed\. Your account name and email are readable in the seals/)).toBeTruthy();
  const details = screen.getByText("About seals, privacy and page layouts").closest("details");
  expect(details.open).toBe(false);
  expect(details.textContent).toContain("These commitments are unsalted");
  expect(details.textContent).toContain("does not establish legal identity");
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Login with Amazon" })).toBeTruthy();
  expect(screen.queryByText(/QRed prepares authentication securely/)).toBeNull();
  expect(screen.getByText("Extra seal pages if needed.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change layout" }));
  fireEvent.click(screen.getByText("More layouts"));
  fireEvent.click(screen.getByRole("radio", { name: "Watermarks with footer fallback" }));
  fireEvent.click(screen.getByRole("button", { name: "Use this layout" }));
  expect(screen.getByText("Page or content size may change.")).toBeTruthy();
  expect(screen.queryByText(/sign-in provider directly/)).toBeNull();
});

it("stays local when wallet access is unavailable and accepts a late provider announcement", async () => {
  render(<PdfSealForm />);
  fireEvent.click(screen.getByRole("button", { name: "Sign with wallet" }));
  expect(screen.getByText(/No browser wallet detected/)).toBeTruthy();
  upload();
  const request = vi.fn().mockRejectedValue(new Error("private provider error"));
  fireEvent(window, new CustomEvent("eip6963:announceProvider", {
    detail: { info: { name: "Test wallet" }, provider: { request } },
  }));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  expect(await screen.findByText(/Use an Ethereum account that supports/)).toBeTruthy();
  expect(screen.queryByText(/private provider error/)).toBeNull();
  expect(prepareAccountPdfSeal).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(sealPdfInBrowser).not.toHaveBeenCalled();
});

it("connects an injected wallet only on request and discards a cancelled connection", async () => {
  const pending = deferred();
  const request = vi.fn().mockReturnValue(pending.promise);
  vi.stubGlobal("ethereum", { request, isMetaMask: true });
  render(<PdfSealForm />);
  fireEvent.click(screen.getByRole("button", { name: "Sign with wallet" }));
  expect(screen.getByRole("option", { name: "MetaMask" })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  expect(request).toHaveBeenCalledWith({ method: "eth_requestAccounts" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel connection" }));
  await act(async () => pending.resolve(["0x" + "aa".repeat(20)]));
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
  expect(screen.queryByText(/Signing address/)).toBeNull();
});

it("does not contact an account service or prepare account signing in offline mode", async () => {
  render(<PdfSealForm />);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Private Key")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  upload();
  expect(screen.getByLabelText("Private Key")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(prepareAccountPdfSeal).not.toHaveBeenCalled();
});

it.each(Object.entries(AUTH_PROVIDERS))(
  "can switch from an offline key to %s after selecting a PDF, with explicit account preparation",
  async (provider, details) => {
    const open = vi.spyOn(window, "open");
    render(<PdfSealForm />);
    fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
    upload();
    expect(fetch).not.toHaveBeenCalled();
    expect(beginAccountSignIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Private Key")).toBeTruthy();

    const choice = screen.getByRole("button", { name: details.button });
    expect(choice.disabled).toBe(false);
    fireEvent.click(choice);

    // Switching away from offline mode leaves the original File selected.
    // Its now-explicit account choice starts preflight, but never auto-opens
    // a popup outside a trusted user gesture.
    expect(screen.queryByLabelText("Private Key")).toBeNull();
    expect(screen.getByLabelText("Open PDF").files[0].name).toBe("source.pdf");
    expect(open).not.toHaveBeenCalled();

    const link = await screen.findByRole("link", { name: details.button });
    expect(link.getAttribute("href")).toBe(urls[provider]);
    expect(beginAccountSignIn).toHaveBeenCalledWith(provider, pages, expect.any(Object));
    expect(open).not.toHaveBeenCalled();
    expect(attestPagesWithAccount).not.toHaveBeenCalled();

    fireEvent.click(link);
    await screen.findByText(/Sealed source.pdf in this browser/);
    expect(attestPagesWithAccount).toHaveBeenCalledOnce();
  },
);

it("hides already-prepared OAuth links immediately when switching to an offline key", async () => {
  render(<PdfSealForm />);
  upload();
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.google.button })).toBeNull();
  expect(screen.getByRole("button", { name: AUTH_PROVIDERS.google.button }).disabled).toBe(false);
  expect(screen.getByLabelText("Private Key")).toBeTruthy();
});

it("allows leaving offline signing before selecting a PDF, without any auth request", () => {
  render(<PdfSealForm />);
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  const choice = screen.getByRole("button", { name: AUTH_PROVIDERS.google.button });
  expect(choice.disabled).toBe(false);
  fireEvent.click(choice);
  expect(screen.queryByLabelText("Private Key")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(prepareAccountPdfSeal).not.toHaveBeenCalled();
});

it("prepares provider authorization URLs after the PDF and layout, without opening tabs", async () => {
  const open = vi.spyOn(window, "open");
  const { container } = render(<PdfSealForm />);
  expect(screen.getByText("Extra seal pages if needed.")).toBeTruthy();
  expect(screen.queryByLabelText("Private Key")).toBeNull();
  const choices = container.querySelectorAll(".sealing-method-grid button");
  expect(choices).toHaveLength(5);
  expect(choices[3].textContent.trim()).toBe("Sign with wallet");
  expect(choices[4].getAttribute("aria-label")).toBe("Private key (offline)");
  upload();
  const google = await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  const microsoft = screen.getByRole("link", { name: AUTH_PROVIDERS.microsoft.button });
  const amazon = screen.getByRole("link", { name: AUTH_PROVIDERS.amazon.button });
  for (const [provider, link] of [["google",google],["microsoft",microsoft],["amazon",amazon]]) {
    expect(link.getAttribute("href")).toBe(urls[provider]);
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("href")).not.toContain("private-session-secret");
    expect(beginAccountSignIn).toHaveBeenCalledWith(provider, pages, expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
  }
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  expect(prepareAccountPdfSeal).toHaveBeenCalledWith(expect.objectContaining({ pageScalingStrategy: "watermark-sheets" }));
  expect(sealPdfInBrowser).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each(Object.entries(AUTH_PROVIDERS))("%s opens the prepared provider URL with one native click and seals in memory", async (provider, details) => {
  const open = vi.spyOn(window, "open");
  render(<PdfSealForm />);
  upload();
  const link = await screen.findByRole("link", { name: details.button });
  fireEvent.click(link);
  await screen.findByText(/Sealed source.pdf in this browser/);
  expect(attestPagesWithAccount).toHaveBeenCalledWith(provider, pages,
    expect.objectContaining({
      preparedSession: expect.objectContaining({ provider }), popup: null,
      signal: expect.any(AbortSignal), complete: expect.any(Function),
    }));
  expect(sealPdfInBrowser).not.toHaveBeenCalled(); // PDF was already prepared locally.
  expect(open).not.toHaveBeenCalled(); // Native anchor opens one direct provider tab.
  expect(screen.getByText(/Sealed source.pdf in this browser/).textContent).toBe([
    "Sealed source.pdf in this browser.",
    "Download started: source.qred-sealed.pdf",
    "Clear footer added to page(s) 2 to keep seals readable.",
    "Page 2: The watermark did not fit.",
    "Flattened 1 form field(s). Check the values in your sealed copy.",
  ].join("\n"));
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  expect(HTMLAnchorElement.prototype.click.mock.instances.map(anchor => anchor.download))
    .toEqual(["source.qred-sealed.pdf"]);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:sealed");
  expect(Object.hasOwn(window, "__lastSealResult")).toBe(false);
  expect(finishAccountSignIn).toHaveBeenCalled();
});

it("does not show a link for an unconfigured provider and permits offline sealing", async () => {
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ google: true, microsoft: false, amazon: false }) });
  render(<PdfSealForm />);
  upload();
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.amazon.button })).toBeNull();
  expect(screen.getByRole("button", { name: AUTH_PROVIDERS.amazon.button }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  expect(screen.getByLabelText("Private Key")).toBeTruthy();
});

it("rejects an expired link without opening a popup or stamping", async () => {
  beginAccountSignIn.mockImplementation(async provider => ({ ...session(provider),
    startedAt: Date.now() - 600000 }));
  render(<PdfSealForm />);
  upload();
  await waitFor(() => expect(prepareAccountPdfSeal).toHaveBeenCalledOnce());
  expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.google.button })).toBeNull();
  expect(attestPagesWithAccount).not.toHaveBeenCalled();
});

it("renews the earliest expiring provider links and cleans the replaced sessions while retaining the selected PDF", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T03:00:00Z"));
  const created = [];
  beginAccountSignIn.mockImplementation(async provider => {
    const generation = Math.floor(created.length / 3) + 1;
    const value = { ...session(provider), id: `${provider}-${generation}`,
      authorize_url: urls[provider] + `&generation=${generation}` };
    if (generation === 1 && provider === "microsoft") value.startedAt -= 5000;
    created.push(value);
    return value;
  });
  const open = vi.spyOn(window, "open");
  render(<PdfSealForm />);
  await act(async () => upload());
  const file = screen.getByLabelText("Open PDF").files[0];
  expect(screen.getByRole("link", { name: AUTH_PROVIDERS.google.button }).getAttribute("href"))
    .toBe(urls.google + "&generation=1");
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();

  // The earliest five-minute session started five seconds earlier. Refresh
  // all document-bound links twenty seconds before that session expires.
  await act(async () => vi.advanceTimersByTimeAsync(274999));
  expect(prepareAccountSignIn).toHaveBeenCalledOnce();
  expect(beginAccountSignIn).toHaveBeenCalledTimes(3);
  expect(finishAccountSignIn).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  for (const provider of Object.keys(AUTH_PROVIDERS)) {
    expect(screen.getByRole("link", { name: AUTH_PROVIDERS[provider].button }).getAttribute("href"))
      .toBe(urls[provider] + "&generation=2");
  }
  expect(prepareAccountSignIn).toHaveBeenCalledTimes(2);
  expect(beginAccountSignIn).toHaveBeenCalledTimes(6);
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
  expect(finishAccountSignIn.mock.calls).toEqual(created.slice(0, 3)
    .map(value => [value.provider, value]));
  expect(prepareAccountPdfSeal.mock.calls[0][0].signal.aborted).toBe(true);
  expect(prepareAccountPdfSeal).toHaveBeenLastCalledWith(expect.objectContaining({
    file, pageScalingStrategy: "watermark-sheets",
  }));
  expect(screen.getByLabelText("Open PDF").files[0]).toBe(file);
  expect(attestPagesWithAccount).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();

  const sealing = deferred();
  attestPagesWithAccount.mockImplementationOnce(() => sealing.promise);
  fireEvent.click(screen.getByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(attestPagesWithAccount).toHaveBeenCalledOnce();
  const activeSignIn = attestPagesWithAccount.mock.calls[0][2];
  expect(activeSignIn.preparedSession).toBe(created[3]);

  // A pending account attempt owns these prepared plans and its chosen session.
  // Its refresh timer must not tear down or replace them while sign-in is active.
  await act(async () => vi.advanceTimersByTimeAsync(280000));
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(beginAccountSignIn).toHaveBeenCalledTimes(6);
  expect(finishAccountSignIn).toHaveBeenCalledTimes(3);
  expect(activeSignIn.signal.aborted).toBe(false);
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Waiting for Google sign-in/);
  await act(async () => sealing.resolve({ blob: new Blob(["sealed"]), sealResult: {} }));
  expect(screen.getByText(/Sealed source.pdf in this browser/)).toBeTruthy();
});

// Leave the provider anchor intact until its trusted native navigation occurs;
// a second click must be rejected even before React updates the waiting state.
it("preserves the native provider link and rejects a second login before the waiting view appears", async () => {
  let finishPolling;
  attestPagesWithAccount.mockImplementation((_provider, _pages, options) =>
    new Promise(resolve => { finishPolling = resolve; }).then(receipts => completeAccount(receipts, options)));
  render(<PdfSealForm />);
  upload();
  const link = await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  const secondLink = screen.getByRole("link", { name: AUTH_PROVIDERS.amazon.button });
  const firstClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  fireEvent(link, firstClick);
  expect(firstClick.defaultPrevented).toBe(false);
  expect(link.isConnected).toBe(true);
  expect(screen.getByRole("link", { name: AUTH_PROVIDERS.google.button })).toBe(link);
  expect(link.getAttribute("href")).toBe(urls.google);
  expect(attestPagesWithAccount).not.toHaveBeenCalled();

  const secondClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  fireEvent(secondLink, secondClick);
  expect(secondClick.defaultPrevented).toBe(true);
  await waitFor(() => expect(attestPagesWithAccount).toHaveBeenCalledOnce());
  expect(attestPagesWithAccount.mock.calls[0][0]).toBe("google");
  expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.amazon.button })).toBeNull();
  finishPolling([{}]);
  await screen.findByText(/Sealed source.pdf in this browser/);
});

it("keeps private PDF page content out of the provider link and all third-party network requests", async () => {
  render(<PdfSealForm />);
  upload();
  const link = await screen.findByRole("link", { name: AUTH_PROVIDERS.amazon.button });
  expect(link.href).not.toContain("private page text");
  expect(fetch).toHaveBeenCalledWith("/api/auth/config", expect.any(Object));
  expect(fetch).toHaveBeenCalledTimes(1); // Only QRed configuration; commitments are handled by mock.
});

it("prepares a newly chosen layout only after it is applied, retaining the selected PDF", async () => {
  render(<PdfSealForm />);
  upload();
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  const original = screen.getByLabelText("Open PDF").files[0];
  fireEvent.click(screen.getByRole("button", { name: "Change layout" }));
  fireEvent.click(screen.getByRole("radio", { name: "Separate seal pages" }));
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(1);
  expect(finishAccountSignIn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use this layout" }));
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
  expect(prepareAccountPdfSeal).toHaveBeenLastCalledWith(expect.objectContaining({
    file: original, pageScalingStrategy: "seal-sheets",
  }));
  expect(screen.getByLabelText("Open PDF").files[0]).toBe(original);
  expect(finishAccountSignIn).toHaveBeenCalledTimes(3);
});

it("does not prepare account sessions while its retained view is inactive", async () => {
  const { rerender } = render(<PdfSealForm active={false} />);
  upload();
  expect(fetch).not.toHaveBeenCalled();
  expect(prepareAccountPdfSeal).not.toHaveBeenCalled();
  rerender(<PdfSealForm active />);
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(fetch).toHaveBeenCalledTimes(1);
  rerender(<PdfSealForm active={false} />);
  expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.google.button })).toBeNull();
  expect(finishAccountSignIn).toHaveBeenCalledTimes(3);
  expect(screen.getByLabelText("Open PDF").files[0].name).toBe("source.pdf");
  rerender(<PdfSealForm active />);
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
});

it("keeps offline key input and PDF when its view becomes inactive, with no account requests", async () => {
  const { rerender } = render(<PdfSealForm />);
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  upload();
  fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: "unfinished key input" } });
  rerender(<PdfSealForm active={false} />);
  rerender(<PdfSealForm active />);
  expect(screen.getByLabelText("Private Key").value).toBe("unfinished key input");
  expect(screen.getByLabelText("Open PDF").files[0].name).toBe("source.pdf");
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(prepareAccountPdfSeal).not.toHaveBeenCalled();
});

// The chosen session belongs to the active attestation, even between the native
// link click and deferred polling. Preparation cleanup only owns unused sessions.
it("keeps the chosen session when leaving immediately after its native provider click", async () => {
  let finishPolling;
  attestPagesWithAccount.mockImplementation((_provider, _pages, options) =>
    new Promise(resolve => { finishPolling = resolve; }).then(receipts => completeAccount(receipts, options)));
  const { rerender } = render(<PdfSealForm />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  expect(attestPagesWithAccount).not.toHaveBeenCalled();
  rerender(<PdfSealForm active={false} />);
  expect(finishAccountSignIn.mock.calls.map(([provider]) => provider).sort()).toEqual(["amazon", "microsoft"]);
  await waitFor(() => expect(attestPagesWithAccount).toHaveBeenCalledTimes(1));
  const options = attestPagesWithAccount.mock.calls[0][2];
  expect(options.signal.aborted).toBe(false);
  expect(finishAccountSignIn.mock.calls.map(([provider]) => provider).sort()).toEqual(["amazon", "microsoft"]);
  finishPolling([{}]);
  await screen.findByText(/Sealed source.pdf in this browser/);
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(1);
});

it("reports local PDF preparation before sign-in without locking the document choices", async () => {
  const preparation = deferred();
  const onBusyChange = vi.fn();
  prepareAccountPdfSeal.mockImplementationOnce(() => preparation.promise);
  render(<PdfSealForm onBusyChange={onBusyChange} />);
  upload();
  await waitFor(() => expect(prepareAccountPdfSeal).toHaveBeenCalledOnce());
  const options = prepareAccountPdfSeal.mock.calls[0][0];

  const progress = screen.getByRole("status", { name: "PDF sealing progress" });
  expect(progress.textContent).toMatch(/Preparing PDF/);
  const indicator = screen.getByRole("progressbar", { name: "PDF sealing progress" });
  expect(indicator.hasAttribute("value")).toBe(false);
  expect(indicator.hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.getByLabelText("Open PDF").disabled).toBe(false);
  expect(screen.getByRole("button", { name: "Change layout" }).disabled).toBe(false);
  expect(screen.getByRole("button", { name: "Private key (offline)" }).disabled).toBe(false);
  expect(onBusyChange.mock.calls.some(([busy]) => busy)).toBe(false);

  act(() => options.onProgress({ stage: "reading", pageNumber: 2, pageCount: 5 }));
  expect(progress.textContent).toMatch(/Reading page 2 of 5/);
  for (const [stage, label] of [["recognizing", "Recognizing text"], ["rechecking", "Rechecking text"],
    ["encoding", "Preparing seal data"]]) {
    act(() => options.onProgress({ stage, pageNumber: 5, pageCount: 5 }));
    expect(progress.textContent).toContain(label);
    expect(progress.textContent).toContain("page 5 of 5");
    expect(screen.queryByRole("link", { name: AUTH_PROVIDERS.google.button })).toBeNull();
  }
  await act(async () => preparation.resolve({ pages, finish: vi.fn() }));
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
  expect(onBusyChange.mock.calls.some(([busy]) => busy)).toBe(false);
});

it("ignores abandoned account preparation when the user chooses an offline key", async () => {
  const preparation = deferred();
  prepareAccountPdfSeal.mockImplementationOnce(() => preparation.promise);
  render(<PdfSealForm />);
  upload();
  await waitFor(() => expect(prepareAccountPdfSeal).toHaveBeenCalledOnce());
  const options = prepareAccountPdfSeal.mock.calls[0][0];

  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
  expect(options.signal.aborted).toBe(true);
  act(() => options.onProgress({ stage: "reading", pageNumber: 2, pageCount: 5 }));
  await act(async () => preparation.resolve({ pages, finish: vi.fn() }));

  expect(screen.getByLabelText("Private Key")).toBeTruthy();
  expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
  expect(screen.queryByRole("progressbar", { name: "PDF sealing progress" })).toBeNull();
  expect(beginAccountSignIn).not.toHaveBeenCalled();
  expect(attestPagesWithAccount).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it("distinguishes waiting for sign-in from local sealing and stays busy until the download", async () => {
  const receipts = deferred();
  const completion = deferred();
  const finish = vi.fn(() => completion.promise);
  const onBusyChange = vi.fn();
  prepareAccountPdfSeal.mockResolvedValueOnce({ pages, finish });
  attestPagesWithAccount.mockImplementationOnce((_provider, _pages, options) =>
    receipts.promise.then(value => completeAccount(value, options)));
  render(<PdfSealForm onBusyChange={onBusyChange} />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(attestPagesWithAccount).toHaveBeenCalledOnce());
  const authentication = attestPagesWithAccount.mock.calls[0][2];

  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Waiting for Google sign-in/);
  expect(screen.getByRole("button", { name: "Check sign-in status" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel sealing" }).disabled).toBe(false);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  expect(URL.createObjectURL).not.toHaveBeenCalled();

  await act(async () => receipts.resolve([{}]));
  await waitFor(() => expect(finish).toHaveBeenCalledOnce());
  expect(finish).toHaveBeenCalledWith([{}], expect.objectContaining({
    signal: authentication.signal, onProgress: expect.any(Function), signFinalPdf: finalizePdf,
  }));
  expect(screen.queryByRole("button", { name: "Check sign-in status" })).toBeNull();
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Sealing PDF/);
  act(() => finish.mock.calls[0][1].onProgress({ stage: "checking", pageNumber: 2, pageCount: 5 }));
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Checking seals on page 2 of 5/);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  expect(URL.createObjectURL).not.toHaveBeenCalled();

  await act(async () => completion.resolve({ blob: new Blob(["sealed"]), sealResult: {} }));
  await screen.findByText(/Sealed source.pdf in this browser/);
  const prepareAgain = await screen.findByRole("button", { name: "Prepare sign-in again" });
  expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();

  fireEvent.click(prepareAgain);
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
});

it("clears account sealing progress after a local finishing error and permits retry", async () => {
  const completion = deferred();
  const finish = vi.fn(() => completion.promise);
  const onBusyChange = vi.fn();
  prepareAccountPdfSeal.mockResolvedValueOnce({ pages, finish });
  render(<PdfSealForm onBusyChange={onBusyChange} />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(finish).toHaveBeenCalledOnce());
  expect(onBusyChange).toHaveBeenLastCalledWith(true);

  await act(async () => completion.reject(new Error("Could not write the PDF")));
  await screen.findByText(/PDF sealing failed: Could not write the PDF/);
  const prepareAgain = await screen.findByRole("button", { name: "Prepare sign-in again" });
  expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel sealing" })).toBeNull();
  expect(screen.getByLabelText("Open PDF").disabled).toBe(false);
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(URL.createObjectURL).not.toHaveBeenCalled();

  fireEvent.click(prepareAgain);
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
});

// Settling an attempt must leave a stable result, especially after cancellation.
// Only an explicit retry starts another preparation.
it("cancels local account finishing without downloading or automatically preparing another attempt", async () => {
  const completion = deferred();
  const finish = vi.fn(() => completion.promise);
  const onBusyChange = vi.fn();
  prepareAccountPdfSeal.mockResolvedValueOnce({ pages, finish });
  render(<PdfSealForm onBusyChange={onBusyChange} />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(finish).toHaveBeenCalledOnce());
  const options = finish.mock.calls[0][1];

  fireEvent.click(screen.getByRole("button", { name: "Cancel sealing" }));
  expect(options.signal.aborted).toBe(true);
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Cancelling sealing/);
  expect(screen.getByRole("button", { name: /Cancel sealing|Cancelling/ }).disabled).toBe(true);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  act(() => options.onProgress({ stage: "checking", pageNumber: 2, pageCount: 5 }));
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .not.toMatch(/Checking seals/);

  await act(async () => completion.resolve({ blob: new Blob(["late result"]), sealResult: {} }));
  await screen.findByText(/sealing cancelled/i);
  const prepareAgain = await screen.findByRole("button", { name: "Prepare sign-in again" });
  expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
  expect(prepareAccountPdfSeal).toHaveBeenCalledOnce();
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(URL.createObjectURL).not.toHaveBeenCalled();

  fireEvent.click(prepareAgain);
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(prepareAccountPdfSeal).toHaveBeenCalledTimes(2);
});

it("ignores cancelled sign-in callbacks and a superseded status check while the next attempt is active", async () => {
  const firstAttempt = deferred(), secondAttempt = deferred();
  const firstCheck = deferred(), secondCheck = deferred();
  const onBusyChange = vi.fn();
  attestPagesWithAccount.mockImplementationOnce(() => firstAttempt.promise)
    .mockImplementationOnce(() => secondAttempt.promise);
  checkAccountSignInStatus.mockImplementationOnce(() => firstCheck.promise)
    .mockImplementationOnce(() => secondCheck.promise);
  render(<PdfSealForm onBusyChange={onBusyChange} />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(attestPagesWithAccount).toHaveBeenCalledOnce());
  const first = attestPagesWithAccount.mock.calls[0][2];
  act(() => first.onIdentity({ email: "first@example.test" }));
  expect(screen.getByText(/Authenticated as first@example.test/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check sign-in status" }));
  await waitFor(() => expect(checkAccountSignInStatus).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole("button", { name: "Cancel sealing" }));
  expect(first.signal.aborted).toBe(true);
  act(() => {
    first.onIdentity({ email: "late@example.test" });
    first.onStatus("Obsolete provider status");
  });
  expect(screen.queryByText(/late@example.test|Obsolete provider status/)).toBeNull();
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toMatch(/Cancelling sealing/);
  expect(screen.getByLabelText("Open PDF").disabled).toBe(true);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);

  await act(async () => firstAttempt.resolve({ blob: new Blob(["cancelled"]), sealResult: {} }));
  await screen.findByText(/sealing cancelled/i);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Prepare sign-in again" }));
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(attestPagesWithAccount).toHaveBeenCalledTimes(2));
  const second = attestPagesWithAccount.mock.calls[1][2];
  act(() => {
    second.onIdentity({ email: "second@example.test" });
    second.onStatus("Current provider status");
  });
  fireEvent.click(screen.getByRole("button", { name: "Check sign-in status" }));
  await waitFor(() => expect(checkAccountSignInStatus).toHaveBeenCalledTimes(2));
  act(() => {
    first.onIdentity({ email: "late@example.test" });
    first.onStatus("Obsolete provider status");
  });
  await act(async () => firstCheck.resolve({ status: "ready" }));
  expect(screen.getByText(/Authenticated as second@example.test/)).toBeTruthy();
  expect(screen.queryByText(/late@example.test|Obsolete provider status/)).toBeNull();
  expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
    .toContain("Current provider status");
  expect(screen.getByRole("button", { name: "Checking sign-in..." }).disabled).toBe(true);
  expect(second.signal.aborted).toBe(false);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);

  await act(async () => secondCheck.resolve({ status: "pending" }));
  await act(async () => secondAttempt.resolve({ blob: new Blob(["current"]), sealResult: {} }));
  await screen.findByText(/Sealed source.pdf in this browser/);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
});

it("waits for final-file authorization before downloading the account-sealed PDF", async () => {
  const authorization = deferred();
  finalizePdf.mockImplementationOnce(() => authorization.promise);
  const fingerprints = { pdfDigest: "finished-file-fingerprint", pdfLength: 4096, originalPages: 1, finalPages: 2 };
  const finish = vi.fn(async (_receipts, { signFinalPdf }) => {
    await signFinalPdf(fingerprints);
    return { blob: new Blob(["authorized PDF"]), sealResult: {} };
  });
  prepareAccountPdfSeal.mockResolvedValueOnce({ pages, finish });
  render(<PdfSealForm />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await waitFor(() => expect(finalizePdf).toHaveBeenCalledWith(fingerprints));
  expect(finish.mock.calls[0][1].signFinalPdf).toBe(finalizePdf);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel sealing" }).disabled).toBe(false);
  await act(async () => authorization.resolve({ signature: "verified-by-pdf-finisher" }));
  await screen.findByText(/Sealed source.pdf in this browser/);
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
});

it("does not download a receipt-free fallback when final account authorization fails", async () => {
  finalizePdf.mockRejectedValueOnce(new Error("Sign-in expired while finalizing the PDF"));
  const finish = vi.fn(async (_receipts, { signFinalPdf }) => {
    await signFinalPdf({ pdfDigest: "finished-file-fingerprint", pdfLength: 4096, originalPages: 1, finalPages: 2 });
    return { blob: new Blob(["must not download"]), sealResult: {} };
  });
  prepareAccountPdfSeal.mockResolvedValueOnce({ pages, finish });
  render(<PdfSealForm />);
  upload();
  fireEvent.click(await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button }));
  await screen.findByText(/PDF sealing failed: Sign-in expired while finalizing the PDF/);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(screen.queryByText(/Download started/)).toBeNull();
  expect(screen.getByRole("button", { name: "Prepare sign-in again" })).toBeTruthy();
});

it("retries a temporary sign-in failure in place with the selected PDF", async () => {
  fetch.mockResolvedValueOnce({ ok: false });
  render(<PdfSealForm />);
  upload();
  fireEvent.click(await screen.findByRole("button", { name: "Retry preparation" }));
  await screen.findByRole("link", { name: AUTH_PROVIDERS.google.button });
  expect(screen.queryByText(/Open QRed in a new tab/)).toBeNull();
  expect(prepareAccountPdfSeal.mock.calls[0][0].file).toBe(screen.getByLabelText("Open PDF").files[0]);
});

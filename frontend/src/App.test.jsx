/* @vitest-environment jsdom */
import React from "react";
import { webcrypto } from "node:crypto";
import { File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App, { BuildVersion } from "./App.jsx";
import { PdfSealForm } from "./PdfSealForm.jsx";
import { sealPdfInBrowser } from "./pdfClientSeal.js";
import { createQRedSeals } from "./qredSealer.js";
import { verifyQRedSeals } from "./qredVerifier.js";
import { deriveSigningPublicKey } from "./signingKeys.js";
import { scanPdfSeals } from "./verifier/scanPdf.js";
import * as photoOcr from "./verifier/photoOcr.js";

vi.mock("./pdfClientSeal.js", () => ({ sealPdfInBrowser: vi.fn() }));
vi.mock("./verifier/scanPdf.js", async importOriginal => ({ ...await importOriginal(), scanPdfSeals: vi.fn() }));

const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=";

function openStampTool() {
  render(React.createElement(App));
  fireEvent.click(screen.getByRole("button", { name: "Seal PDF" }));
  chooseOfflineSealing();
}

function chooseOfflineSealing() {
  fireEvent.click(screen.getByRole("button", { name: "Private key (offline)" }));
}

async function showExampleActions() {
  const compare = await screen.findByRole("button", { name: "Compare a copy", exact: true });
  await waitFor(() => expect(compare.disabled).toBe(false));
  fireEvent.click(compare);
  fireEvent.click(await screen.findByRole("button", { name: "Try your own document", exact: true }));
  await screen.findByRole("button", { name: "Seal my PDF", exact: true });
}

async function generateKeys() {
  fireEvent.click(screen.getByRole("button", { name: "Generate key pair" }));
  await screen.findByText(/Key pair generated\./);
  await waitFor(() => expect(screen.getByRole("button", { name: "Save public key" }).disabled).toBe(false));
  return {
    privateKey: screen.getByLabelText("Private Key").value,
    publicKey: window.__qredPublicKeys,
  };
}

function readBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

function keyFile(contents, name) {
  const file = new File([contents], name, { type: "text/plain" });
  // jsdom's File lacks text(); keep a real File and read its actual bytes.
  file.text = () => readBlob(file);
  return file;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function preparePrivateSeal() {
  openStampTool();
  fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
  const pdf = new File(["%PDF-1.4"], "progress.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [pdf] } });
  return pdf;
}

describe("App PDF signing keys", () => {
  it("does not request or send an issuer name when stamping", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Seal PDF" }));
    expect(screen.queryByLabelText("Issuer", { exact: true })).toBeNull();
  });

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    delete window.__lastSealResult;
    vi.stubGlobal("__qredTestMode", true);
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    sealPdfInBrowser.mockReset();
    vi.mocked(scanPdfSeals).mockReset();
    sealPdfInBrowser.mockResolvedValue({
      blob: new Blob(["sealed in browser"], { type: "application/pdf" }),
      sealResult: { document_id: "DOC-DEFAULT", total_seals: 1 },
    });
    URL.createObjectURL = vi.fn(() => "blob:download");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    delete window.__lastSealResult;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("groups camera and files under Check document with a separate sealing task", () => {
    render(React.createElement(App));
    expect(screen.getByRole("heading", { name: "Check document" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Camera", exact: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "File", exact: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "QRed home", description: "Document sealing & verification" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Seal PDF" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "What if a date changes? Try an example" })).toBeTruthy();
    expect(screen.queryByLabelText("Private Key")).toBeNull();
    expect(screen.queryByText("More options", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use issuer public key", exact: true, hidden: true })).toBeNull();
    expect(document.querySelector('[data-qred-view="home"] input[type="file"]')).toBeNull();
    expect(document.querySelector(".qred-home-footer .qred-build-version")).toBeTruthy();
  });

  // These values are compiled into this application's own content-hashed bundle.
  // Never fetch the server's current build-info.json to label an older cached client.
  it("shows the running build and source date without requesting server metadata", () => {
    const commit = "a".repeat(40);
    render(<BuildVersion commit={commit} revisionDate="2026-12-07" />);
    const link = screen.getByRole("link", { name: "Build aaaaaaaa" });
    expect(link.getAttribute("href")).toBe("https://github.com/greyphilosophy/QRed/commit/" + commit);
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Dec 7, 2026").getAttribute("datetime")).toBe("2026-12-07");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not invent a link or date when build metadata is unavailable", () => {
    const { rerender } = render(<BuildVersion commit={null} revisionDate="2026-12-07" />);
    expect(screen.getByText("Build unknown")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.querySelector("time")).toBeNull();
    rerender(<BuildVersion commit={"b".repeat(40)} revisionDate="2026-02-30" />);
    expect(screen.getByRole("link", { name: "Build bbbbbbbb" })).toBeTruthy();
    expect(document.querySelector("time")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not offer a return after cancelling the File picker", async () => {
    render(<App />);
    const input = screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc");
    const open = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
    expect(open).toHaveBeenCalledOnce();
    fireEvent(input, new Event("cancel"));
    fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
    await screen.findByRole("heading", { name: "Check document", exact: true });
    expect(screen.queryByRole("button", { name: "Return to document check", exact: true })).toBeNull();
    expect(scanPdfSeals).not.toHaveBeenCalled();
  });

  it("does not offer a return after opening the camera and going Back without a capture", async () => {
    vi.spyOn(photoOcr, "createPhotoOcrReader").mockReturnValue({
      prepare: vi.fn().mockResolvedValue(), read: vi.fn(), dispose: vi.fn(),
    });
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }], getVideoTracks: () => [] };
    const originalDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Camera", exact: true }));
      await waitFor(() => expect(document.querySelector("video")?.srcObject).toBe(stream));
      fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
      await screen.findByRole("heading", { name: "Check document", exact: true });
      expect(stop).toHaveBeenCalled();
      expect(document.querySelector("video")).toBeNull();
      expect(screen.queryByRole("button", { name: "Return to document check", exact: true })).toBeNull();
    } finally {
      if (originalDevices) Object.defineProperty(navigator, "mediaDevices", originalDevices);
      else delete navigator.mediaDevices;
    }
  });

  it.each([["Mozilla/5.0 (Linux; Android 17) Mobile", true], ["Mozilla/5.0 (X11; Linux x86_64)", false]])(
    "shows the airplane-mode note only for mobile devices (%s)", (agent, mobile) => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
      render(<App />);
      expect(Boolean(screen.queryByText("Use airplane mode for extra security"))).toBe(mobile);
    });

  it("opens direct seal links and uses a safe home fallback for Back", () => {
    window.history.replaceState(null, "", "/#/seal");
    render(<App />);
    expect(screen.getByRole("heading", { name: "Seal PDF" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
    expect(screen.getByRole("heading", { name: "Check document" })).toBeTruthy();
  });

  it("opens direct example links, focuses its heading, and safely returns home", () => {
    window.history.replaceState(null, "", "/#/example");
    render(<App />);
    const heading = screen.getByRole("heading", { name: "Try an example", exact: true });
    expect(document.title).toBe("QRed — Try an example");
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("heading", { name: "Meet a seal", exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
    expect(screen.getByRole("heading", { name: "Check document", exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Return to document check" })).toBeNull();
  });

  it("resets only the example when browser history reopens it", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "What if a date changes? Try an example" }));
    const compare = await screen.findByRole("button", { name: "Compare a copy", exact: true });
    await waitFor(() => expect(compare.disabled).toBe(false));
    fireEvent.click(compare);
    expect(screen.getByRole("heading", { name: "Compare the copy", exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
    expect(screen.queryByRole("button", { name: "Return to document check" })).toBeNull();
    window.history.back();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Meet a seal", exact: true })).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Try an example", exact: true }));
    window.history.forward();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Check document", exact: true })).toBeTruthy());
    expect(document.querySelector('[data-qred-view="example"]')).toBeNull();
  });

  it("keeps a real PDF check separate while the example is open and returns to the check choices", async () => {
    const { seals } = await createQRedSeals({ content: "Keep this real document", privateKey, publicKey });
    let pending;
    vi.mocked(scanPdfSeals).mockImplementation((_file, options) => new Promise(resolve => { pending = { ...options, resolve }; }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
    fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
      target: { files: [new NodeFile(["%PDF-1.4"], "real-check.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(pending).toBeTruthy());
    await act(async () => { for (const seal of seals) await pending.onSeal(seal); });
    fireEvent.change(await screen.findByLabelText("Open issuer public key file"), {
      target: { files: [keyFile(publicKey, "real-issuer.txt")] },
    });
    await screen.findByText(/Public key opened/);
    expect(document.querySelector(".verification-result")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
    const picker = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByRole("button", { name: "What if a date changes? Try an example" }));
    const heading = screen.getByRole("heading", { name: "Try an example", exact: true });
    await act(async () => pending.resolve({ sealCount: seals.length, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] }));
    expect(window.location.hash).toBe("#/example");
    expect(document.activeElement).toBe(heading);
    expect(pending.signal.aborted).toBe(false);
    await showExampleActions();
    fireEvent.click(screen.getByRole("button", { name: "Check my document", exact: true }));
    expect(screen.getByRole("heading", { name: "Check document", exact: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Camera", exact: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "File", exact: true })).toBeTruthy();
    expect(picker).not.toHaveBeenCalled();
    expect(document.querySelector('[data-qred-view="camera"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to document check" }));
    expect(screen.getByText(`Found ${seals.length} QRed seal${seals.length === 1 ? "" : "s"} across 1 of 1 PDF pages.`)).toBeTruthy();
    expect(document.querySelectorAll(".verification-result")).toHaveLength(1);
    expect(document.querySelector(".verification-result h3").textContent).toBe("Seal authenticated");
    expect(document.querySelector(".verification-result pre").textContent).toBe("Keep this real document");
  });

  it("resumes the selected PDF, signing key and layout from the example sealing action", async () => {
    openStampTool();
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
    const pdf = new File(["%PDF-1.4"], "keep-for-sealing.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Change layout" }));
    fireEvent.click(screen.getByRole("radio", { name: "Separate seal pages" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this layout" }));
    fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
    fireEvent.click(screen.getByRole("button", { name: "What if a date changes? Try an example" }));
    await showExampleActions();
    fireEvent.click(screen.getByRole("button", { name: "Seal my PDF", exact: true }));
    expect(window.location.hash).toBe("#/seal");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Seal PDF", exact: true }));
    expect(screen.getByLabelText("Open PDF").files[0]).toBe(pdf);
    expect(screen.getByLabelText("Private Key").value).toBe(privateKey);
    expect(screen.getByText("Separate seal pages", { exact: true })).toBeTruthy();
    expect(sealPdfInBrowser).not.toHaveBeenCalled();
  });

  it("keeps the PDF, key and layout when opening About and using app/browser Back", async () => {
    const scroll = vi.fn(), previous = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Seal PDF" }));
      const heading = screen.getByRole("heading", { name: "Seal PDF" });
      expect(window.location.hash).toBe("#/seal");
      expect(document.activeElement).toBe(heading);
      chooseOfflineSealing();
      fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
      const pdf = new File(["%PDF-1.4"], "keep-me.pdf", { type: "application/pdf" });
      fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [pdf] } });
      fireEvent.click(screen.getByRole("button", { name: "Change layout" }));
      fireEvent.click(screen.getByRole("radio", { name: "Separate seal pages" }));
      fireEvent.click(screen.getByRole("button", { name: "Use this layout" }));
      fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
      expect(screen.getByRole("heading", { name: "What is QRed?" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Seal PDF" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
      await waitFor(() => expect(screen.getByRole("heading", { name: "Seal PDF" })).toBeTruthy());
      expect(screen.getByText("keep-me.pdf")).toBeTruthy();
      expect(screen.getByText("Separate seal pages", { exact: true })).toBeTruthy();
      expect(screen.getByLabelText("Private Key").value).toBe(privateKey);
      window.history.back();
      await waitFor(() => expect(screen.getByRole("heading", { name: "Check document" })).toBeTruthy());
      window.history.forward();
      await waitFor(() => expect(screen.getByRole("heading", { name: "Seal PDF" })).toBeTruthy());
      expect(screen.getByLabelText("Open PDF").files[0]).toBe(pdf);
    } finally {
      if (previous === undefined) delete HTMLElement.prototype.scrollIntoView;
      else HTMLElement.prototype.scrollIntoView = previous;
    }
  });

  it("starts with empty signing keys and generates a matching pair without a network request", async () => {
    render(React.createElement(PdfSealForm));
    chooseOfflineSealing();
    expect(screen.getByLabelText("Private Key").value).toBe("");
    expect(window.__qredPublicKeys).toBe("");
    expect(screen.queryByRole("button", { name: "Use Default Keys" })).toBeNull();
    expect(screen.getByText(/Raw 32-byte Ed25519 seed/)).toBeTruthy();
    const keys = await generateKeys();
    expect(keys.privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(keys.publicKey).toBe(await deriveSigningPublicKey(keys.privateKey));
    expect(screen.getByLabelText("Private Key").type).toBe("password");
    expect(fetch).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["ML-DSA-44", /can fit in one QR code/],
    ["ML-DSA-65", /at least two QR codes/],
  ])("keeps the %s key label through downloads, import and local verification", async (algorithm, sizeHint) => {
    const selectPublicKey = vi.fn();
    render(<PdfSealForm onUsePublicKey={selectPublicKey} />);
    chooseOfflineSealing();
    const selector = screen.getByLabelText("New key algorithm");
    expect(selector.value).toBe("Ed25519");
    fireEvent.change(selector, { target: { value: algorithm } });
    expect(screen.getByText(sizeHint)).toBeTruthy();
    const keys = await generateKeys();
    expect(keys.privateKey.startsWith(`QRed-${algorithm}-private:`)).toBe(true);
    expect(keys.publicKey.startsWith(`QRed-${algorithm}-public:`)).toBe(true);

    // Changing the next key's algorithm must never relabel the current seed.
    fireEvent.change(selector, { target: { value: "Ed25519" } });
    expect(screen.getByText(`Signing with ${algorithm}.`)).toBeTruthy();
    expect(screen.getByText(/Generate a new pair to switch algorithms/).textContent).toContain(algorithm);
    expect(screen.queryByRole("button", { name: "Save SSH public key" })).toBeNull();
    const identifier = screen.getByLabelText("Public key identifier (optional)");
    for (const value of ["github:Example", "gitlab:Example"]) {
      fireEvent.change(identifier, { target: { value } });
      expect(screen.getByText(/GitHub and GitLab require Ed25519/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(true);
    }
    fireEvent.change(identifier, { target: { value: "did:web:issuer.example" } });
    expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
    // Drain both delayed key downloads here so their releases cannot hit a later PDF test's URL mock.
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Save public key" }));
      fireEvent.click(screen.getByRole("button", { name: "Save private key" }));
      vi.advanceTimersByTime(1000);
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
    expect(HTMLAnchorElement.prototype.click.mock.instances.map(link => link.download))
      .toEqual(["public", "private"].map(kind => `qred-${algorithm.toLowerCase()}-${kind}-key.txt`));
    expect(await readBlob(URL.createObjectURL.mock.calls[0][0])).toBe(keys.publicKey + "\n");
    const saved = keyFile(URL.createObjectURL.mock.calls[1][0], "private.txt");
    cleanup();
    render(<PdfSealForm onUsePublicKey={selectPublicKey} />);
    chooseOfflineSealing();
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [saved] } });
    await screen.findByText(`Signing with ${algorithm}.`);
    await waitFor(() => expect(screen.getByLabelText("New key algorithm").value).toBe(algorithm));
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    fireEvent.click(screen.getByRole("button", { name: "Use public key to verify" }));
    expect(selectPublicKey).toHaveBeenCalledWith(keys.publicKey);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps signing keys out of the test global on normal page loads", async () => {
    vi.stubGlobal("__qredTestMode", undefined);
    const selectPublicKey = vi.fn();
    const { unmount } = render(<PdfSealForm onUsePublicKey={selectPublicKey} />);
    chooseOfflineSealing();
    const keys = await generateKeys();
    fireEvent.click(screen.getByRole("button", { name: "Use public key to verify" }));
    expect(selectPublicKey).toHaveBeenCalledWith(await deriveSigningPublicKey(keys.privateKey));
    // Expose the public key only to explicitly enabled test harnesses.
    expect(Object.hasOwn(window, "__qredPublicKeys")).toBe(false);
    unmount();
    expect(Object.hasOwn(window, "__qredPublicKeys")).toBe(false);
  });

  it("defaults to watermark with appended overflow and verifies the generated pair's real signature using the selected public key", async () => {
    const selectPublicKey = vi.fn();
    render(<PdfSealForm onUsePublicKey={selectPublicKey} />);
    chooseOfflineSealing();
    const keys = await generateKeys();
    const pdf = new File(["%PDF-1.4"], "source.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [pdf] } });
    expect(screen.getByText("Watermarks", { exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await screen.findByText(/Sealed source\.pdf in this browser\./);
    expect(sealPdfInBrowser).toHaveBeenCalledWith(expect.objectContaining({ file: pdf, ...keys, pageScalingStrategy: "watermark-sheets" }));
    fireEvent.click(screen.getByRole("button", { name: "Use public key to verify" }));
    expect(selectPublicKey).toHaveBeenCalledWith(keys.publicKey);
    const { seals } = await createQRedSeals({ content: "Generated key test", ...keys });
    await expect(verifyQRedSeals(seals, selectPublicKey.mock.calls[0][0]))
      .resolves.toMatchObject({ status: "VALID", content: "Generated key test" });
  });

  it.each([true, false])("downloads the sealed PDF with its completion notices and test result exposure set to %s", async testMode => {
    vi.stubGlobal("__qredTestMode", testMode);
    const result = {
      blob: new Blob(["sealed PDF"]),
      sealResult: { document_id: "DOC-INTERNAL", total_seals: 6, encoding: "binary" },
      sheetCount: 2, sheetPages: [1, 2, 3], footerPages: [1],
      ocrUnavailablePages: [2], flattenedFieldCount: 3,
    };
    sealPdfInBrowser.mockResolvedValueOnce(result);
    openStampTool();
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
    fireEvent.change(screen.getByLabelText("Open PDF"), {
      target: { files: [new File(["%PDF-1.4"], "report.PDF", { type: "application/pdf" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    const confirmation = await screen.findByText(/Sealed report\.PDF in this browser\./);
    // Keep encoding, QR capacity and document IDs out of the ordinary success
    // message; the user needs the saved filename and page-handling notices.
    expect(confirmation.textContent).toBe([
      "Sealed report.PDF in this browser.",
      "Download started: report.qred-sealed.pdf",
      "OCR was unavailable on page(s) 2. Their seals use the PDF text or visual reference. Load the English reader and seal again to include image lettering.",
      "Appended 2 seal sheets containing the whole document. Scan their large codes in any order, then photograph the 3 original pages.",
      // A mixed packet can contain both a footer and a backup sheet.
      "Clear footer added to page(s) 1 to keep seals readable.",
      "Flattened 3 form field(s). Check the values in your sealed copy.",
    ].join("\n"));
    expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(result.blob);
    expect(HTMLAnchorElement.prototype.click.mock.instances.map(link => link.download))
      .toEqual(["report.qred-sealed.pdf"]);
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:download");
    if (testMode) expect(window.__lastSealResult).toBe(result.sealResult);
    else expect(Object.hasOwn(window, "__lastSealResult")).toBe(false);
  });

  it("releases the PDF download URL when the browser cannot start the download", async () => {
    preparePrivateSeal();
    HTMLAnchorElement.prototype.click.mockImplementationOnce(() => { throw new Error("Download blocked"); });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await screen.findByText("PDF sealing failed: Download blocked");
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:download");
    expect(screen.queryByText(/Download started/)).toBeNull();
    expect(Object.hasOwn(window, "__lastSealResult")).toBe(false);
    expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
  });

  it("downloads reusable raw keys separately, with no private data in the public download", async () => {
    openStampTool();
    const keys = await generateKeys();
    fireEvent.click(screen.getByRole("button", { name: "Save public key" }));
    const publicDownload = await readBlob(URL.createObjectURL.mock.calls[0][0]);
    expect(publicDownload).toBe(keys.publicKey + "\n");
    expect(publicDownload).not.toContain(keys.privateKey);
    fireEvent.click(screen.getByRole("button", { name: "Save private key" }));
    expect(await readBlob(URL.createObjectURL.mock.calls[1][0])).toBe(keys.privateKey + "\n");
    expect(HTMLAnchorElement.prototype.click.mock.instances.map((link) => link.download)).toEqual([
      "qred-ed25519-public-key.txt", "qred-ed25519-private-key.txt",
    ]);
    expect(screen.getByText(/This file is unencrypted/)).toBeTruthy();
  });

  it("exports only the current Ed25519 public key in OpenSSH format for signing", async () => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
    await screen.findByText("Signing with Ed25519.");
    fireEvent.change(screen.getByLabelText("New key algorithm"), { target: { value: "ML-DSA-65" } });
    const save = screen.getByRole("button", { name: "Save SSH public key" });
    vi.useFakeTimers();
    try {
      fireEvent.click(save);
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    expect(HTMLAnchorElement.prototype.click.mock.instances.map(link => link.download)).toEqual(["qred-ed25519.pub"]);
    // The SSH download is meant for a public profile. Check the entire file against the fixture's public key.
    expect(await readBlob(URL.createObjectURL.mock.calls[0][0]))
      .toBe("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHguFWX4ta8MJyhfpuR9MIOZCfThnjYT3Xba9skCOYtE\n");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("restores an existing private key and derives its public key before sealing", async () => {
    openStampTool();
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: privateKey } });
    await waitFor(() => expect(window.__qredPublicKeys).toBe(publicKey.replace(/=$/, "")));
    expect(screen.queryByLabelText("Public Key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Derive public key" })).toBeNull();
    expect(screen.getByLabelText("Private Key").value).toBe(privateKey);
    expect(window.__qredPublicKeys).toBe(publicKey.replace(/=$/, ""));
    const pdf = new File(["%PDF-1.4"], "saved-key.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await screen.findByText(/Sealed saved-key\.pdf/);
  });

  it("opens saved key files in a fresh tool and stamps with the same identity without networking", async () => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    const keys = await generateKeys();
    fireEvent.click(screen.getByRole("button", { name: "Save private key" }));
    fireEvent.click(screen.getByRole("button", { name: "Save public key" }));
    const privateFile = keyFile(URL.createObjectURL.mock.calls[0][0], "qred-ed25519-private-key.txt");
    cleanup();
    render(<PdfSealForm />);
    chooseOfflineSealing();
    fireEvent.click(screen.getByRole("button", { name: "Show private key" }));
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [privateFile] } });
    await screen.findByText(/Private key opened\. Matching public key derived/);
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    expect(screen.getByLabelText("Private Key").type).toBe("password");
    expect(window.__qredPublicKeys).toBe(keys.publicKey);
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [new File(["pdf"], "imported.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await screen.findByText(/Sealed imported\.pdf in this browser/);
    expect(sealPdfInBrowser).toHaveBeenCalledWith(expect.objectContaining(keys));
    expect(fetch).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["private", "not a key", "key.txt", /Private key must be/],
    ["private", publicKey, "qred-ed25519-public-key.txt", /Choose a private key file instead/],
    ["private", "x".repeat(4097), "document.txt", /4 KB or less/],
  ])("keeps the current pair when a %s file is invalid or mismatched (%#)", async (kind, text, name, error) => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    const keys = await generateKeys();
    fireEvent.change(screen.getByLabelText(`Open ${kind} key file`), { target: { files: [keyFile(text, name)] } });
    await screen.findByText(error);
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    expect(window.__qredPublicKeys).toBe(keys.publicKey);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(screen.getByLabelText(`Open ${kind} key file`).value).toBe("");
  });

  it.each([
    ["Ed25519", " " + privateKey.replace("_", "/") + " ", privateKey.slice(0, -1), "github:Example"],
    ["ML-DSA-44", " QRed-ML-DSA-44-private:" + privateKey.slice(0, -1) + " ", "QRed-ML-DSA-44-private:" + privateKey.slice(0, -1), "did:web:issuer.example"],
  ])("keeps the public identifier when reopening an equivalent %s private key", async (algorithm, pasted, saved, identifier) => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    const input = screen.getByLabelText("Public key identifier (optional)");
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: pasted } });
    await screen.findByText(`Signing with ${algorithm}.`);
    fireEvent.change(input, { target: { value: identifier } });
    const file = keyFile(saved, "private.txt");
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [file] } });
    await screen.findByText(/Private key opened/);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(input.value).toBe(identifier);
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: pasted } });
    expect(input.value).toBe(identifier);
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [new File(["pdf"], "reopened.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await screen.findByText(/Sealed reopened\.pdf/);
    expect(sealPdfInBrowser).toHaveBeenCalledWith(expect.objectContaining({ issuerDid: identifier }));
  });

  it.each([
    ["a different algorithm", "QRed-ML-DSA-65-private:", ""],
    ["invalid padding on a labeled seed", "QRed-ML-DSA-44-private:", "="],
    ["invalid Ed25519 padding", "", "=="],
  ])("confirms replacement and resets the identifier for %s", async (_, prefix, padding) => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    const input = screen.getByLabelText("Public key identifier (optional)");
    const seed = privateKey.slice(0, -1);
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: prefix + seed + padding } });
    fireEvent.change(input, { target: { value: "did:web:issuer.example" } });
    const file = keyFile((prefix ? "QRed-ML-DSA-44-private:" : "") + seed, "private.txt");
    window.confirm.mockReturnValueOnce(false);
    const open = () => fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [file] } });
    open();
    await screen.findByText("Key import cancelled. Current keys kept.");
    expect(input.value).toBe("did:web:issuer.example");
    open();
    await screen.findByText(/Private key opened/);
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("");
  });

  it("keeps keys on a file read failure and allows retrying a cancelled replacement", async () => {
    render(<PdfSealForm />);
    chooseOfflineSealing();
    const keys = await generateKeys();
    const broken = keyFile(privateKey, "key.txt");
    broken.text = () => Promise.reject(new Error("read failed"));
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [broken] } });
    await screen.findByText(/Could not read the key file/);
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    expect(window.__qredPublicKeys).toBe(keys.publicKey);
    const saved = keyFile(privateKey, "qred-ed25519-private-key.txt");
    window.confirm.mockReturnValue(false);
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [saved] } });
    await screen.findByText("Key import cancelled. Current keys kept.");
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    expect(window.__qredPublicKeys).toBe(keys.publicKey);
    window.confirm.mockReturnValue(true);
    fireEvent.change(screen.getByLabelText("Open private key file"), { target: { files: [saved] } });
    await screen.findByText(/Private key opened\. Matching public key derived/);
    expect(screen.getByLabelText("Private Key").value).toBe(privateKey.replace(/=$/, ""));
    expect(window.__qredPublicKeys).toBe(publicKey.replace(/=$/, ""));
  });

  it("rejects an invalid private key before processing a PDF", async () => {
    openStampTool();
    fireEvent.change(screen.getByLabelText("Private Key"), { target: { value: "not-a-key" } });
    fireEvent.change(screen.getByLabelText("Open PDF"), { target: { files: [new File(["pdf"], "test.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    expect(await screen.findByText(/Private key must be.*32-byte Ed25519 seed/)).toBeTruthy();
    expect(sealPdfInBrowser).not.toHaveBeenCalled();
  });

  it("keeps existing keys if replacement is cancelled or secure generation fails", async () => {
    openStampTool();
    const keys = await generateKeys();
    window.confirm.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Generate key pair" }));
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    window.confirm.mockReturnValue(true);
    vi.stubGlobal("crypto", {});
    fireEvent.click(screen.getByRole("button", { name: "Generate key pair" }));
    await screen.findByText(/Key generation failed:.*HTTPS/);
    expect(screen.getByLabelText("Private Key").value).toBe(keys.privateKey);
    expect(window.__qredPublicKeys).toBe(keys.publicKey);
  });

  it("hides private keys by default and discards them when finishing the sealing session", async () => {
    openStampTool();
    await generateKeys();
    const input = screen.getByLabelText("Private Key");
    fireEvent.click(screen.getByRole("button", { name: "Show private key" }));
    expect(input.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Hide private key" }));
    expect(input.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Finish & clear", exact: true }));
    // The test harness must not retain the key after the signing form unmounts.
    expect(Object.hasOwn(window, "__qredPublicKeys")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Seal PDF" }));
    expect(screen.queryByLabelText("Private Key")).toBeNull();
    chooseOfflineSealing();
    await waitFor(() => expect(screen.getByLabelText("Private Key").value).toBe(""));
    expect(window.__qredPublicKeys).toBe("");
  });

  it("shows immediate private sealing progress and protects the active job until it downloads", async () => {
    const completion = deferred();
    sealPdfInBrowser.mockImplementationOnce(() => completion.promise);
    const pdf = preparePrivateSeal();
    // App's verifier loads its public trust key on mount; offline signing
    // must not add network requests to that already-started page work.
    const requestsBeforeSealing = fetch.mock.calls.length;
    const seal = screen.getByRole("button", { name: "Seal and save PDF" });
    fireEvent.click(seal);

    expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
      .toMatch(/Sealing PDF/);
    expect(screen.getByLabelText("Open PDF").disabled).toBe(true);
    expect(screen.getByLabelText("Private Key").disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Change layout" }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Remove PDF" }).disabled).toBe(true);
    const clear = screen.getByRole("button", { name: "Finish & clear" });
    expect(clear.disabled).toBe(true);
    fireEvent.click(clear);
    expect(screen.getByRole("heading", { name: "Seal PDF", exact: true })).toBeTruthy();
    fireEvent.click(seal);
    await waitFor(() => expect(sealPdfInBrowser).toHaveBeenCalledOnce());
    const options = sealPdfInBrowser.mock.calls[0][0];
    expect(options.file).toBe(pdf);
    expect(options.signal.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Cancel sealing" }).disabled).toBe(false);
    const indicator = screen.getByRole("progressbar", { name: "PDF sealing progress" });
    expect(indicator.hasAttribute("value")).toBe(false);
    expect(indicator.hasAttribute("aria-valuenow")).toBe(false);

    for (const [stage, text] of [
      ["reading", /Reading page 2 of 5/],
      ["signing", /Creating document seals/],
      ["placing", /Adding seals to page 2 of 5/],
      ["checking", /Checking seals on page 2 of 5/],
      ["saving", /Preparing sealed PDF/],
    ]) {
      act(() => options.onProgress({ stage, pageNumber: 2, pageCount: 5 }));
      expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent).toMatch(text);
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(requestsBeforeSealing);

    fireEvent.click(screen.getByRole("button", { name: "About QRed", exact: true }));
    expect(screen.getByRole("heading", { name: "What is QRed?" })).toBeTruthy();
    expect(options.signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back", exact: true }));
    const progressPanel = (await screen.findByRole("status", { name: "PDF sealing progress" })).closest("section");
    await waitFor(() => expect(document.activeElement).toBe(progressPanel));
    expect(screen.getByRole("button", { name: "Finish & clear" }).disabled).toBe(true);

    await act(async () => completion.resolve({ blob: new Blob(["sealed"]), sealResult: {} }));
    await screen.findByText(/Sealed progress.pdf in this browser/);
    expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
    expect(screen.queryByRole("progressbar", { name: "PDF sealing progress" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish & clear" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
    expect(URL.createObjectURL).toHaveBeenCalledOnce();

    const retry = deferred();
    sealPdfInBrowser.mockImplementationOnce(() => retry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await waitFor(() => expect(sealPdfInBrowser).toHaveBeenCalledTimes(2));
    const next = sealPdfInBrowser.mock.calls[1][0];
    act(() => next.onProgress({ stage: "reading", pageNumber: 3, pageCount: 4 }));
    // A completed job was never aborted, but its queued updates still belong
    // to that old attempt and cannot overwrite the new job's progress.
    act(() => options.onProgress({ stage: "checking", pageNumber: 2, pageCount: 5 }));
    expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
      .toMatch(/Reading page 3 of 4/);
    await act(async () => retry.resolve({ blob: new Blob(["sealed again"]), sealResult: {} }));
    await screen.findByText(/Sealed progress.pdf in this browser/);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
  });

  it("keeps cancelled private sealing busy until it stops and never downloads its late result", async () => {
    const completion = deferred();
    sealPdfInBrowser.mockImplementationOnce(() => completion.promise);
    preparePrivateSeal();
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await waitFor(() => expect(sealPdfInBrowser).toHaveBeenCalledOnce());
    const options = sealPdfInBrowser.mock.calls[0][0];

    fireEvent.click(screen.getByRole("button", { name: "Cancel sealing" }));
    expect(options.signal.aborted).toBe(true);
    expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
      .toMatch(/Cancelling sealing/);
    expect(screen.getByRole("button", { name: /Cancel sealing|Cancelling/ }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Finish & clear" }).disabled).toBe(true);
    act(() => options.onProgress({ stage: "checking", pageNumber: 2, pageCount: 5 }));
    expect(screen.getByRole("status", { name: "PDF sealing progress" }).textContent)
      .not.toMatch(/Checking seals/);

    await act(async () => completion.resolve({ blob: new Blob(["late result"]), sealResult: {} }));
    const result = await screen.findByText(/sealing cancelled/i);
    expect(result.textContent).not.toMatch(/Account sealing/);
    expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancel sealing|Cancelling/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish & clear" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
    expect(screen.getByLabelText("Private Key").value).toBe(privateKey);
    expect(screen.getByLabelText("Open PDF").files[0].name).toBe("progress.pdf");
    expect(URL.createObjectURL).not.toHaveBeenCalled();

    act(() => options.onProgress({ stage: "saving" }));
    expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("clears private sealing progress on failure and leaves the same document ready to retry", async () => {
    const completion = deferred();
    sealPdfInBrowser.mockImplementationOnce(() => completion.promise);
    preparePrivateSeal();
    fireEvent.click(screen.getByRole("button", { name: "Seal and save PDF" }));
    await waitFor(() => expect(sealPdfInBrowser).toHaveBeenCalledOnce());

    await act(async () => completion.reject(new Error("Could not read the PDF")));
    await screen.findByText(/PDF sealing failed: Could not read the PDF/);
    expect(screen.queryByRole("status", { name: "PDF sealing progress" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel sealing" })).toBeNull();
    expect(screen.getByRole("button", { name: "Seal and save PDF" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Finish & clear" }).disabled).toBe(false);
    expect(screen.getByLabelText("Open PDF").files[0].name).toBe("progress.pdf");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

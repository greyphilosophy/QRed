/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PdfSealInput } from "./PdfSealInput.jsx";
import { scanPdfSeals } from "./scanPdf.js";
import { createPdfFileCheck } from "./pdfFileCheck.js";

vi.mock("./scanPdf.js", async original => ({ ...await original(), scanPdfSeals: vi.fn() }));
const summary = { pageCount: 2, pagesWithSeals: 1, sealCount: 1, missingPages: [2], failedPages: [] };
const frame = { width: 20, height: 30, data: new Uint8ClampedArray(20 * 30 * 4) };
const choose = () => fireEvent.change(screen.getByLabelText("Open PDF to verify"), {
  target: { files: [{ name: "pages.pdf", type: "application/pdf", arrayBuffer: async () => new TextEncoder().encode("synthetic").buffer }] },
});

beforeEach(() => {
  vi.mocked(scanPdfSeals).mockReset();
  vi.stubGlobal("ImageData", class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData: vi.fn() });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("publishes PDF results only after collection and shows unreadable pages separately", async () => {
  const complete = vi.fn(), check = createPdfFileCheck({ onComplete: complete });
  vi.mocked(scanPdfSeals).mockImplementation(async (_file, callbacks) => {
    callbacks.onProgress({ pageNumber: 1, pageCount: 2 });
    await callbacks.onSeal("seal", frame, { pdfPageNumber: 1 });
    expect(complete).not.toHaveBeenCalled();
    return summary;
  });
  render(<PdfSealInput check={check} />);
  choose();
  await screen.findByText(/No readable seal on PDF page\(s\): 2/);
  expect(complete).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Stop reading PDF" })).toBeNull();
});

it("cancels an old PDF when another is selected and ignores its late result", async () => {
  const pending = [];
  vi.mocked(scanPdfSeals).mockImplementation((_file, callbacks) => new Promise(resolve => pending.push({ callbacks, resolve })));
  const complete = vi.fn(), check = createPdfFileCheck({ onComplete: complete });
  render(<PdfSealInput check={check} />);
  choose();
  await waitFor(() => expect(pending).toHaveLength(1));
  choose();
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].callbacks.signal.aborted).toBe(true);
  await expect(pending[0].callbacks.onSeal("stale", frame)).rejects.toMatchObject({ name: "AbortError" });
  await act(async () => pending[0].resolve(summary));
  expect(screen.getByRole("button", { name: "Stop reading PDF" })).toBeTruthy();
  await act(async () => pending[1].resolve(summary));
  expect(complete).toHaveBeenCalledOnce();
  await screen.findByText(/Found 1 QRed seal/);
});

it("stops and clears pending PDF work with a new collection session", async () => {
  let callbacks;
  vi.mocked(scanPdfSeals).mockImplementation((_file, options) => { callbacks = options; return new Promise(() => {}); });
  const check = createPdfFileCheck();
  const view = render(<PdfSealInput check={check} session={0} />);
  choose();
  await waitFor(() => expect(callbacks).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Stop reading PDF" }));
  expect(callbacks.signal.aborted).toBe(true);
  expect(screen.getByText(/No results from this upload were retained/)).toBeTruthy();
  callbacks = null; choose();
  await waitFor(() => expect(callbacks).toBeTruthy());
  view.rerender(<PdfSealInput check={check} session={1} />);
  await waitFor(() => expect(callbacks.signal.aborted).toBe(true));
  expect(screen.queryByRole("status")).toBeNull();
});

it("shows PDF errors and permits another file", async () => {
  vi.mocked(scanPdfSeals).mockRejectedValue(new Error("Invalid PDF structure"));
  render(<PdfSealInput />);
  choose();
  await screen.findByText("Could not read PDF seals: Invalid PDF structure");
  expect(screen.getByLabelText("Open PDF to verify").disabled).toBe(false);
});

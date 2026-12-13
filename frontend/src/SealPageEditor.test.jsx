/* @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SealPageEditor } from "./SealPageEditor.jsx";
import { loadPdfTools } from "./pdf/loadPdfTools.js";

vi.mock("./pdf/loadPdfTools.js", () => ({ loadPdfTools: vi.fn() }));

const sampleFile = new File(["sample"], "manifest.pdf");
const page = { width: 612, height: 792, suggestions: [] };
const renderPage = vi.fn();
const openEditorPreview = vi.fn();

function Draft({ initial = {}, changed, ...props }) {
  const [choices, setChoices] = useState(initial);
  return <SealPageEditor file={sampleFile} defaultLayout="watermark-sheets" choices={choices}
    onChange={next => { setChoices(next); changed?.(next); }} {...props} />;
}

beforeEach(() => {
  loadPdfTools.mockResolvedValue({ openEditorPreview });
  openEditorPreview.mockResolvedValue({ pageCount: 6, render: renderPage });
  renderPage.mockResolvedValue(page);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const button = name => screen.getByRole("button", { name });
const select = mode => fireEvent.change(screen.getByRole("combobox", { name: "Seal on this page" }), { target: { value: mode } });
const waitForPage = () => screen.findByText(/8.5 × 11 in/);

it("offers empty boxes without changing a page until one is accepted, with no change to neighboring layouts", async () => {
  const changed = vi.fn();
  const boxes = [{ x: 48, y: 105, size: 144 }, { x: 240, y: 180, size: 180 }];
  renderPage.mockResolvedValue({ ...page, suggestions: boxes });
  render(<Draft initial={{ 3: { mode: "watermark" } }} changed={changed} />);
  await waitForPage();
  expect(screen.getByText("Possible QR box · 2 in")).toBeTruthy();
  fireEvent.click(button("Ignore"));
  expect(screen.getByText("Possible QR box · 2.5 in")).toBeTruthy();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Use box"));
  expect(changed).toHaveBeenCalledWith({ 1: { mode: "visible", box: boxes[1] }, 3: { mode: "watermark" } });
  expect(screen.getByLabelText("Top (pt)").valueAsNumber).toBe(180);
  select("pale");
  expect(changed).toHaveBeenLastCalledWith({ 1: { mode: "pale", box: boxes[1] }, 3: { mode: "watermark" } });
  select("");
  expect(changed).toHaveBeenLastCalledWith({ 3: { mode: "watermark" } });
});

it("offers manual layouts and QR box suggestions only when the signature can fit one code", async () => {
  renderPage.mockResolvedValue({ ...page, suggestions: [{ x: 36, y: 108, size: 144 }] });
  const { rerender } = render(<Draft version="6" />);
  await waitForPage();
  const option = name => screen.getByRole("option", { name });
  expect(option("Place a pale watermark").disabled).toBe(true);
  expect(option("Place a visible QR").disabled).toBe(true);
  expect(option("Auto-positioned watermark").disabled).toBe(false);
  expect(option("Separate seal pages").disabled).toBe(false);
  expect(screen.queryByRole("button", { name: "Use box" })).toBeNull();
  expect(screen.getByText(/ML-DSA-65.*multiple QR codes/)).toBeTruthy();
  expect(button("Apply layouts").disabled).toBe(false);
  for (const version of ["7", "4"]) {
    rerender(<Draft version={version} />);
    expect(option("Place a visible QR").disabled).toBe(false);
    expect(option("Place a pale watermark").disabled).toBe(false);
    expect(button("Use box")).toBeTruthy();
  }
});

it("moves and resizes in displayed points with arrow or keyboard input, keeping the QR inside the page", async () => {
  const changed = vi.fn();
  render(<Draft changed={changed} />);
  await waitForPage();
  select("visible");
  const seal = button(/Move seal/);
  const input = name => screen.getByLabelText(name + " (pt)");
  fireEvent.change(input("Left"), { target: { value: "0" } });
  fireEvent.change(input("Top"), { target: { value: "0" } });
  fireEvent.change(input("Size"), { target: { value: "1" } });
  fireEvent.change(input("Size"), { target: { value: "144" } });
  fireEvent.blur(input("Size"));
  fireEvent.keyDown(seal, { key: "ArrowUp" });
  fireEvent.keyDown(seal, { key: "ArrowRight" });
  fireEvent.keyDown(seal, { key: "ArrowDown", shiftKey: true });
  expect(changed).toHaveBeenLastCalledWith({ 1: { mode: "visible", box: { x: 1, y: 0, size: 145 } } });
  expect(parseFloat(seal.style.width)).toBeCloseTo(14500 / page.width);
  expect(parseFloat(seal.style.height)).toBeCloseTo(14500 / page.height);
});

it("converts pointer drags to points using the actual paper rectangle and limits the resize handle", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const changed = vi.fn();
  render(<Draft changed={changed} initial={{ 1: { mode: "pale", box: { x: 30, y: 40, size: 160 } } }} />);
  await waitForPage();
  const seal = button(/Move seal/);
  seal.setPointerCapture = vi.fn();
  seal.parentElement.getBoundingClientRect = () => ({ width: 306, height: 396 });
  fireEvent.pointerDown(seal, { clientX: 50, clientY: 60 });
  fireEvent.pointerMove(seal, { clientX: 65, clientY: 80 });
  fireEvent.lostPointerCapture(seal);
  expect(changed).toHaveBeenLastCalledWith({ 1: { mode: "pale", box: { x: 60, y: 80, size: 160 } } });
  fireEvent.pointerDown(seal.querySelector("[data-resize]"), { clientX: 60, clientY: 60 });
  fireEvent.pointerMove(seal, { clientX: 400, clientY: 450 });
  expect(changed).toHaveBeenLastCalledWith({ 1: { mode: "pale", box: { x: 60, y: 80, size: 552 } } });
});

it("limits thumbnail rendering and opens the exact failed pages even when they are far apart", async () => {
  const problems = [{ pageNumber: 2, reason: "QR too small." }, { pageNumber: 6, reason: "Unreadable." }];
  const retry = vi.fn();
  const { unmount } = render(<Draft problems={problems} retrying onDone={retry} />);
  await waitForPage();
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Page layouts" }));
  expect(button("Page 2, failed last attempt").getAttribute("aria-current")).toBe("page");
  expect(renderPage.mock.calls.filter(([, , options]) => options.thumbnail).map(([n]) => n)).toEqual([1, 2, 3]);
  select("legal-footer");
  expect(screen.getByText(/8.5 × 14 in/)).toBeTruthy();
  expect(screen.getByText(/flatten interactive fields/)).toBeTruthy();
  fireEvent.click(button("Next problem"));
  await waitForPage();
  expect(button("Page 6, failed last attempt").getAttribute("aria-current")).toBe("page");
  expect(screen.getByText("Unreadable.")).toBeTruthy();
  select("shrink-footer");
  expect(parseFloat(screen.getByRole("img").style.width)).toBeLessThan(100);
  fireEvent.click(button("Next problem"));
  await screen.findByText(/8.5 × 14 in/);
  fireEvent.click(button("Retry"));
  expect(retry).toHaveBeenCalledOnce();
  unmount();
  expect(openEditorPreview.mock.calls[0][1].signal.aborted).toBe(true);
  for (const [, , { signal }] of renderPage.mock.calls) expect(signal.aborted).toBe(true);
});

it("keeps recovery options available when a page cannot be drawn and never displays PDF exception details", async () => {
  renderPage.mockRejectedValue(new Error("sensitive text"));
  const changed = vi.fn();
  render(<Draft changed={changed} />);
  await screen.findByText(/Page preview unavailable/);
  expect(screen.queryByText(/sensitive text/)).toBeNull();
  expect(screen.getByRole("option", { name: "Place a pale watermark" }).disabled).toBe(true);
  select("seal-sheets");
  expect(changed).toHaveBeenCalledWith({ 1: { mode: "seal-sheets" } });
});

it("disables apply if opening fails and allows returning without a stale draft", async () => {
  const cancel = vi.fn();
  openEditorPreview.mockRejectedValue(new Error("sensitive path"));
  render(<Draft onCancel={cancel} />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Unable to open"));
  expect(button("Apply layouts").disabled).toBe(true);
  fireEvent.click(button("Cancel"));
  expect(cancel).toHaveBeenCalledOnce();
});

it("previews the minimum number of signed codes separately from the first-page navigation code", async () => {
  renderPage.mockResolvedValue({ width: 400, height: 400, suggestions: [] });
  const { container, rerender } = render(<Draft version="3" defaultLayout="shrink-footer" />);
  const codes = () => container.querySelectorAll(".page-editor-paper .page-editor-seal");
  await screen.findByText(/Estimated layout/);
  expect(codes()).toHaveLength(2);
  rerender(<Draft version="6" defaultLayout="shrink-footer" />);
  expect(screen.getByText(/footer may not fit/i)).toBeTruthy();
  expect(codes()).toHaveLength(0);
  select("legal-footer");
  expect(screen.queryByText(/footer may not fit/i)).toBeNull();
  expect(codes()).toHaveLength(3);
  select("seal-sheets");
  expect(codes()).toHaveLength(0);
});

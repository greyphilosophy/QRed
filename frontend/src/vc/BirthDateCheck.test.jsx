/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPhotoOcrReader, openPagePhoto } from "../verifier/photoOcr.js";
import BirthDateCheck from "./BirthDateCheck.jsx";

vi.mock("../verifier/photoOcr.js", () => ({ createPhotoOcrReader: vi.fn(), openPagePhoto: vi.fn() }));

const frame = new Blob(["fictional"], { type: "image/png" });
const date = "2023-10-05";
const reading = text => ({ words: text ? [{ text }] : [] });
let page, reader;
beforeEach(() => {
  page = document.createElement("canvas");
  page.width = 500; page.height = 386;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  openPagePhoto.mockResolvedValue(page);
  reader = { read: vi.fn(), dispose: vi.fn() };
  createPhotoOcrReader.mockReturnValue(reader);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

async function selectDate() {
  const selector = await screen.findByRole("button", { name: /Mark a date corner/ });
  selector.getBoundingClientRect = () => ({ width: 1000, height: 772, left: -200, top: -100 });
  fireEvent.click(selector, { clientX: 142, clientY: 208, detail: 1 });
  fireEvent.click(selector, { clientX: 232, clientY: 232, detail: 1 });
  expect(screen.getByLabelText("Selected date area").width).toBe(360);
  fireEvent.click(screen.getByText("Read selected date"));
  return selector;
}

it("checks an optional separate photo, highlights exactly the changed year digit and preserves a disputed day", async () => {
  reader.read.mockResolvedValueOnce(reading("2022-10-05")).mockResolvedValueOnce(reading("2022-10-08"));
  render(<BirthDateCheck frame={null} date={date} />);
  fireEvent.click(screen.getByText("Check printed birth date"));
  fireEvent.change(screen.getByLabelText("Certificate photo"), { target: { files: [frame] } });
  expect(screen.getByText(/no verified link/)).toBeTruthy();
  expect(reader.read).not.toHaveBeenCalled();
  const selector = await selectDate();
  await screen.findByText(/readings disagree/);
  // A value-only assertion accepts a mark on the first or third 2 of 2022.
  const rows = [...document.querySelectorAll(".birth-result span")];
  expect(rows.map(row => row.innerHTML)).toEqual([
    "202<mark>3</mark>-10-0<mark>5</mark>",
    "202<mark>2</mark>-10-05",
    "202<mark>2</mark>-10-0<mark>8</mark>",
  ]);
  fireEvent.click(selector, { clientX: 100, clientY: 200, detail: 1 });
  expect(screen.queryByText(/readings disagree/)).toBeNull();
  expect(reader.dispose).toHaveBeenCalled();
});

it.each([
  [date, date, /Both readings match/],
  [date, "2023-10-08", /readings disagree/],
  ["2022-10-05", "2022-10-05", /readings differ/],
  [date, "unrelated text", /reading was unclear/],
  ["", "", /reading was unclear/],
])("reports readings %s and %s without choosing the answer that matches", async (first, second, summary) => {
  reader.read.mockResolvedValueOnce(reading(first)).mockResolvedValueOnce(reading(second));
  render(<BirthDateCheck frame={frame} date={date} />);
  expect(openPagePhoto).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Check printed birth date"));
  expect(openPagePhoto).toHaveBeenCalledWith(frame);
  await selectDate();
  expect(await screen.findByText(summary)).toBeTruthy();
  expect(screen.queryByText(/unrelated text/)).toBeNull();
  expect(reader.read.mock.calls.map(call => call.length)).toEqual([1, 1]);
});

it("closes a pending read, releases the frame and ignores late OCR", async () => {
  let resolve;
  reader.read.mockReturnValue(new Promise(done => { resolve = done; }));
  render(<BirthDateCheck frame={frame} date={date} />);
  fireEvent.click(screen.getByText("Check printed birth date"));
  await selectDate();
  fireEvent.click(screen.getByText("Close date check"));
  expect(reader.dispose).toHaveBeenCalled();
  expect([page.width, page.height]).toEqual([0, 0]);
  await act(async () => resolve(reading(date)));
  expect(reader.read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("status")).toBeNull();
});

it("accepts keyboard selection and keeps worker errors private", async () => {
  reader.read.mockRejectedValue(new Error("private fixture detail"));
  render(<BirthDateCheck frame={frame} date={date} />);
  fireEvent.click(screen.getByText("Check printed birth date"));
  const selector = await screen.findByRole("button", { name: /Mark a date corner/ });
  fireEvent.click(selector);
  fireEvent.keyDown(selector, { key: "ArrowRight", shiftKey: true });
  fireEvent.keyDown(selector, { key: "ArrowDown", shiftKey: true });
  fireEvent.click(selector);
  fireEvent.click(screen.getByText("Read selected date"));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not read");
  expect(document.body.textContent).not.toContain("private fixture detail");
  expect(reader.dispose).toHaveBeenCalledTimes(1);
});

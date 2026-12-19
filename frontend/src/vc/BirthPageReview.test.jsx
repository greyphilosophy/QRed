/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CredentialPaperComparison } from "../mdoc/MdocPaperComparison.jsx";
import * as pdf from "../verifier/pdfPagePhoto.js";
import { BirthCredential } from "./BirthCredential.jsx";
import { licenseFrontFields } from "./aamva.js";
import * as ocr from "./birthPageOcr.js";
import * as registry from "../registry/sync.js";

const fields = [
  { id: "name", label: "Name", value: "Tim Doe" },
  { id: "birthDate", label: "Date of birth", value: "2023-10-05" },
  { id: "gender", label: "Gender", value: "Male" },
];
const renderCard = (id = 1, state = "signed") => <BirthCredential key={id} active
  credential={{ id, state, result: { proofValid: state === "signed", fields, issuer: "https://hospital.example/issuer" }, frame: new Blob(["image"]) }} />;
function page(...lines) {
  return { width: 600, height: 900, words: lines.flatMap((line, i) => line.split(" ").map((text, j) => ({
    text, confidence: 96, bbox: { x0: 30 + j * 56, y0: 30 + i * 50, x1: 80 + j * 56, y1: 50 + i * 50 },
  }))) };
}

beforeEach(() => {
  vi.spyOn(ocr, "readBirthPage");
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:private");
    static revokeObjectURL = vi.fn();
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function unsignedLicense() {
  const barcodeFields = licenseFrontFields(new Map([
    ["DAC", "AVERY"], ["DBB", "04191988"], ["DDE", "N"], ["DCK", "PRIVATE"], ["DAD", "  "], ["ZZX", "UNKNOWN"],
  ]));
  const view = render(<BirthCredential active credential={{ state: "no-credential", barcodeFields, frame: new Blob(["back"]) }} />);
  expect(ocr.readBirthPage).not.toHaveBeenCalled();
  expect(view.container.textContent).not.toMatch(/AVERY|04191988/);
  return () => {
    const file = new File(["front"], "front.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Card front to compare"), { target: { files: [file] } });
    return file;
  };
}

it("keeps agreement separate from issuer authenticity through review, replacement and removal", async () => {
  ocr.readBirthPage.mockResolvedValueOnce(page("FN: AVERY", "3 DOB: 04/19/1988"))
    .mockResolvedValueOnce(page("FN: AVERY", "DOB: 04/19/1989"));
  const choose = unsignedLicense();
  const front = choose();
  await screen.findByText("2 of 2 fields matched by OCR · 0 flagged");
  expect(ocr.readBirthPage.mock.calls[0][0]).toBe(front);
  expect(Object.keys(ocr.readBirthPage.mock.calls[0][1]).sort()).toEqual(["onProgress", "signal"]);
  const summary = () => screen.getByRole("region", { name: "Review summary" }).textContent;
  expect(summary()).toContain("Document consistency · Fields match");
  expect(summary()).toContain("Issuer authenticity · Unverified");
  expect(document.body.textContent).not.toMatch(/Signed|signature covers|PRIVATE|UNKNOWN/);
  fireEvent.click(screen.getByText("Review all fields"));
  fireEvent.click(screen.getByText("Difference found"));
  fireEvent.click(screen.getByText("Review summary"));
  expect(summary()).toContain("Differences found");
  choose();
  await screen.findByText("1 of 2 fields matched by OCR · 1 flagged");
  expect(screen.getByText("Barcode value")).toBeTruthy();
  expect(screen.getByText("Front reading")).toBeTruthy();
  expect(screen.getByText("0/1 reviewed")).toBeTruthy();
  fireEvent.click(screen.getByText("Review summary"));
  expect(summary()).toContain("Review incomplete");
  fireEvent.click(screen.getByText("Continue review"));
  fireEvent.click(screen.getByText("Can't tell"));
  expect(summary()).toContain("Inconclusive");
  expect(summary()).toContain("Issuer authenticity · Unverified");
  expect(JSON.stringify(window.history.state)).not.toMatch(/AVERY|04191988|1989|blob:/);
  fireEvent.click(screen.getByText("Remove front"));
  expect(document.body.textContent).not.toMatch(/AVERY|04191988|Review summary/);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

it("cancels stale front OCR and keeps missing or unreadable fields open for review", async () => {
  const pending = Promise.withResolvers();
  ocr.readBirthPage.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page("FN: AVERY"))
    .mockRejectedValueOnce(Error("OCR unavailable"));
  const choose = unsignedLicense();
  choose();
  choose();
  expect(ocr.readBirthPage.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => pending.resolve(page("FN: AVERY", "DOB: 04191988")));
  expect(await screen.findByText(/Couldn’t locate this field/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/signed value/i);
  expect(screen.queryByRole("region", { name: "Review summary" })).toBeNull();
  choose();
  await screen.findByText(/Text recognition failed/);
  expect(screen.getByText("0/2 reviewed")).toBeTruthy();
  expect(screen.getByText("Barcode value")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/signed value/i);
  expect(screen.queryByRole("region", { name: "Review summary" })).toBeNull();
});

it("prioritizes the differing date, keeps missing values unlocated and links the page to the shared review", async () => {
  ocr.readBirthPage.mockResolvedValueOnce(page("Tim Doe", "DOB: 2022-10-05"));
  const view = render(renderCard());
  expect(await screen.findByText("1 of 3 fields matched by OCR · 2 flagged")).toBeTruthy();
  expect(ocr.readBirthPage.mock.calls[0][0]).toBeInstanceOf(Blob);
  expect(Object.keys(ocr.readBirthPage.mock.calls[0][1]).sort()).toEqual(["onProgress", "signal"]);
  const card = () => within(view.container.querySelector(".review-reading"));
  expect(card().getByText("Date of birth")).toBeTruthy();
  expect([...view.container.querySelectorAll(".review-reading mark")].map(m => m.textContent)).toEqual(["3", "2"]);
  const full = within(screen.getByRole("region", { name: "Full page photo" }));
  expect(full.getAllByRole("button", { name: /Matching text/ })).toHaveLength(2);
  fireEvent.click(card().getByText("Difference found"));
  expect(card().getByText("Gender")).toBeTruthy();
  expect(card().queryByRole("img")).toBeNull();
  expect(card().getByText(/Couldn’t locate this field/)).toBeTruthy();
  expect(window.history.state.qredReview).toBeTruthy();
  expect(JSON.stringify(window.history.state)).not.toMatch(/Doe|202[23]|blob:|Male/);
  fireEvent.click(full.getByRole("button", { name: /Different or extra text/ }));
  expect(card().getByText("Difference found").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("Next reading"));
  fireEvent.click(card().getByText("Can't tell"));
  expect(screen.getByText("2 of 2 fields reviewed · 1 different · 1 uncertain")).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private");
});

it("opens a complete OCR match at the summary with issuer uncertainty intact and optional review", async () => {
  ocr.readBirthPage.mockResolvedValueOnce(page("Tim Doe", "DOB: 2023-10-05", "Male"));
  const view = render(renderCard());
  expect(await screen.findByText("3 of 3 fields matched by OCR · 0 flagged")).toBeTruthy();
  const summary = screen.getByRole("region", { name: "Review summary" });
  expect(summary.textContent).toContain("3 of 3 fields matched by OCR");
  expect(summary.textContent).not.toMatch(/0 of 0|fields reviewed|authenticated|verified/i);
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("Signature matches the key in this barcode.")).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  expect(view.container.querySelector(".review-reading, .review-totals, .photo-stage")).toBeNull();
  expect(screen.queryByText("Check printed birth date")).toBeNull();
  expect(screen.queryByText("Revisit readings")).toBeNull();
  fireEvent.click(screen.getByText("View full page"));
  expect(screen.getByText("Check printed birth date")).toBeTruthy();
  expect(view.container.querySelectorAll(".photo-stage .matched")).toHaveLength(4);
  fireEvent.click(screen.getByText("Back to summary"));
  expect(screen.getByRole("region", { name: "Review summary" })).toBeTruthy();
  expect(ocr.readBirthPage).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Review all fields"));
  expect(view.container.querySelector(".review-reading").textContent).toContain("Tim Doe");
  fireEvent.click(screen.getByLabelText("Automatically load next"));
  fireEvent.click(screen.getByText("Difference found"));
  fireEvent.click(screen.getByLabelText("Show matching words too"));
  expect(view.container.querySelectorAll(".photo-stage rect")).toHaveLength(2);
  expect(view.container.querySelectorAll(".photo-stage rect.different")).toHaveLength(2);
  expect(view.container.querySelector('[data-field="name"]').dataset.status).toBe("match");
  expect(screen.getByText("1/3 reviewed")).toBeTruthy();
  fireEvent.click(screen.getByText("Review summary"));
  expect(screen.getByText("1 of 3 fields reviewed · 1 different · 0 uncertain")).toBeTruthy();
});

it("keeps competing dates visible in the same review and offers the independent manual tool", async () => {
  ocr.readBirthPage.mockResolvedValueOnce(page("2023-10-05", "2022-10-05"));
  const view = render(renderCard());
  const other = await screen.findByText(/Other possible readings include 2023-10-05/);
  expect(other.closest(".review-reading")).toBeTruthy();
  expect(view.container.querySelector(".birth-observed .review-text").textContent).toBe("2022-10-05");
  expect(view.container.querySelector(".difference-location-mark.uncertain")).toBeTruthy();
  expect(screen.getByText("Check printed birth date")).toBeTruthy();
});

it("leaves unchecked fields available through an OCR failure and clears decisions on retry", async () => {
  ocr.readBirthPage.mockRejectedValueOnce(new Error("private error")).mockResolvedValueOnce(page("2022-10-05"));
  render(renderCard());
  expect((await screen.findByRole("alert")).textContent).toContain("Text recognition failed");
  expect(screen.queryByText(/private error/)).toBeNull();
  fireEvent.click(screen.getByText("Can't tell"));
  expect(screen.getByText("1/3 reviewed")).toBeTruthy();
  fireEvent.click(screen.getByText("Read page again"));
  expect(await screen.findByText("0/3 reviewed")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("starts only after signature success and ignores a late reading after changing credentials", async () => {
  const pending = Promise.withResolvers();
  ocr.readBirthPage.mockReturnValueOnce(pending.promise);
  const view = render(renderCard(1, "invalid"));
  expect(ocr.readBirthPage).not.toHaveBeenCalled();
  view.rerender(renderCard(2));
  const { signal } = ocr.readBirthPage.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  view.rerender(renderCard(3, "checking"));
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(page("2022-10-05")));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(view.container.textContent).not.toMatch(/Doe|202[23]|Review summary/);
});

// Browser history may point to the earlier flagged-only summary. A recorded
// discrepancy on a machine match must still count when that entry reopens.
it("keeps decisions about OCR matches when returning to an earlier summary", async () => {
  ocr.readBirthPage.mockResolvedValueOnce(page("2022-10-05", "Tim Doe", "Male"));
  render(renderCard());
  fireEvent.click(await screen.findByText("Difference found"));
  const summary = window.history.state;
  expect(screen.getByText("1 of 1 fields reviewed · 1 different · 0 uncertain")).toBeTruthy();
  fireEvent.click(screen.getByText("Review all fields"));
  fireEvent.click(screen.getByText("Next reading"));
  fireEvent.click(screen.getByText("Difference found"));
  act(() => {
    window.history.replaceState(summary, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: summary }));
  });
  expect(screen.getByText("2 of 3 fields reviewed · 2 different · 0 uncertain")).toBeTruthy();
});

it.each([
  ["missing", ["Tim Doe", "Male"]],
  ["uncertain", ["Tim Doe", "2023-10-05", "Male"]],
  ["changed", ["Tim Doe", "DOB: 2022-10-05", "Male"]],
  ["unreadable", []],
])("keeps %s fields in guided review instead of opening a match summary", async (_, lines) => {
  ocr.readBirthPage.mockResolvedValueOnce(page(...lines));
  render(renderCard());
  expect(await screen.findByText("Reading 1 of " + (lines.length ? 1 : 3))).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Review summary" })).toBeNull();
  expect(screen.getByText("Date of birth", { selector: ".review-reason" })).toBeTruthy();
});

it.each([
  [{ issuerTrusted: true }, "Issuer recognized"],
  [{ expired: true }, "This credential has expired."],
  [{ notYetValid: true }, "Credential or signature is dated in the future."],
])("preserves credential status on a complete match (%s)", async (status, message) => {
  ocr.readBirthPage.mockResolvedValueOnce(page("Tim Doe", "DOB: 2023-10-05", "Male"));
  const now = Date.now(), date = delta => new Date(now + delta).toISOString();
  const issuer = "https://hospital.example/issuer", keyId = "did:web:hospital.example#one";
  const validity = { state: "active", effectiveAt: date(-60000), expiresAt: date(60000) };
  const key = { id: keyId, publicKeyMultibase: "test", ...validity };
  const credentialType = "BirthCertificateCredential";
  vi.spyOn(registry, "getRegistrySnapshot").mockReturnValue({
    issuedAt: date(-60000), refreshAfter: date(30000), expiresAt: date(60000),
    issuers: [{ id: issuer, organization: "Fictional Hospital", credentialTypes: [credentialType], keys: [key], ...validity }],
  });
  render(<BirthCredential active credential={{ state: "signed", frame: new Blob(["image"]),
    result: { fields, issuer, keyId, proofValid: true, publicKeyMultibase: key.publicKeyMultibase, credentialType,
      created: now, from: status.notYetValid ? now + 60000 : now, until: status.expired ? now : Infinity } }} />);
  expect(await screen.findByRole("region", { name: "Review summary" })).toBeTruthy();
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  expect(Boolean(screen.queryByText("Issuer authority unconfirmed"))).toBe(!status.issuerTrusted);
});

function paperReview() {
  const fields = [{ id: "DBB", label: "Date of birth", aliases: ["dob"], value: "10052023" }];
  const file = new File(["paper"], "paper.pdf", { type: "application/pdf" });
  vi.spyOn(pdf, "renderPdfPagePhoto").mockImplementation(async (_file, number, signal, onCount) => {
    signal.throwIfAborted();
    onCount(2);
    return new Blob([String(number)]);
  });
  const comparison = revision => <CredentialPaperComparison active fields={fields} paper={file} paperRevision={revision} />;
  const view = render(comparison(1));
  return () => view.rerender(comparison(2));
}

it("restores only the current PDF page’s decision and discards it on paper replacement", async () => {
  // A repeated field and identical reading on another page still need a separate decision.
  ocr.readBirthPage.mockResolvedValue(page("DOB: 10052022"));
  const replace = paperReview();
  const difference = () => screen.findByRole("button", { name: "Difference found" });
  fireEvent.click(await difference());
  const summary = () => screen.findByRole("region", { name: "Review summary" });
  expect((await summary()).textContent).toContain("1 of 1 fields reviewed · 1 different");
  fireEvent.click(screen.getByText("Next PDF page"));
  expect((await difference()).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("Can't tell"));
  expect((await summary()).textContent).toContain("1 of 1 fields reviewed · 0 different · 1 uncertain");
  fireEvent.click(screen.getByText("Previous PDF page"));
  const returned = await summary();
  expect(returned.textContent).toContain("1 of 1 fields reviewed · 1 different");
  expect(returned.textContent).toContain("Page 1 of 2");
  fireEvent.click(within(returned).getByText("Revisit readings"));
  expect((await difference()).getAttribute("aria-pressed")).toBe("true");
  expect(ocr.readBirthPage).toHaveBeenCalledTimes(3);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(window.history.state)).not.toMatch(/DBB|1005202|blob:/);
  replace();
  expect((await difference()).getAttribute("aria-pressed")).toBe("false");
});

it.each(["text", "location"])("invalidates decisions after PDF %s changes and on explicit rotation", async change => {
  const date = change === "text" ? "10052021" : "10052022";
  const changed = page("DOB: " + date);
  if (change === "location") changed.words[1].bbox.x0 += 4;
  ocr.readBirthPage.mockResolvedValueOnce(page("DOB: 10052022")).mockResolvedValue(changed);
  paperReview();
  const difference = () => screen.findByRole("button", { name: "Difference found" });
  fireEvent.click(await difference());
  fireEvent.click(screen.getByText("Next PDF page"));
  await difference();
  fireEvent.click(screen.getByText("Previous PDF page"));
  expect((await difference()).getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector(".birth-observed").textContent).toContain(date);
  fireEvent.click(screen.getByLabelText("Automatically load next"));
  fireEvent.click(await difference());
  expect((await difference()).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("Rotate page"));
  expect((await difference()).getAttribute("aria-pressed")).toBe("false");
  expect(ocr.readBirthPage.mock.lastCall[1].turns).toBe(1);
});

it("shows signed indicators separately and never labels an undisclosed indicator No", () => {
  const result = { proofValid: true, fields, issuer: "https://hospital.example/issuer",
    birthRecord: { covered: 9, deceased: true, amended: null } };
  const { rerender } = render(<BirthCredential credential={{ state: "signed", result, id: 1 }} active />);
  const panel = screen.getByLabelText("Signed birth record");
  expect(panel.textContent).toContain("9 of 24 record items included");
  expect(panel.textContent).toContain("Deceased · Yes");
  expect(panel.textContent).toContain("Amended · Unknown");
  expect(panel.dataset.flagged).toBe("true");
  rerender(<BirthCredential credential={{ state: "invalid", result, id: 2 }} active />);
  expect(screen.queryByLabelText("Signed birth record")).toBeNull();
});

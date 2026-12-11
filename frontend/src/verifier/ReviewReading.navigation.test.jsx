/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecognitionDetails, ReviewReading } from "./ReviewReading.jsx";
import { createReviewItems } from "./reviewFindings.js";

afterEach(cleanup);

it("shows the authenticated passage and both panel readings with the shared review decisions", () => {
  const signed = "Header\nAmount 7 units\nFooter";
  const comparison = { status: "uncertain", words: [], differences: [], navigationOverlaps: [{
    expected: "Amount 7 units", observed: "7", boxes: [{ x0: 200, y0: 300, x1: 340, y1: 404 }],
    readings: [{ label: "First reading", text: "7 not" }, { label: "Current reading", text: "7" }],
  }] };
  const items = createReviewItems(comparison);
  expect(items).toHaveLength(1);
  const page = { page: { content: signed, status: "VALID", signature_valid: true }, comparison,
    url: "blob:original-document", width: 600, height: 800 };
  const onDecision = vi.fn();
  const view = render(<><ol><ReviewReading page={page} item={items[0]} onDecision={onDecision} /></ol>
    <RecognitionDetails item={items[0]} index={0} total={items.length} /></>);
  const card = view.container.querySelector(".review-reading");
  const reference = view.container.querySelector(".review-sealed-text .review-reference");
  expect(reference?.textContent).toBe("Amount 7 units");
  expect(view.container.querySelector(".review-sealed-text").textContent).toContain("Sealed text:");
  expect(within(card).getByText("QRed mark overlaps text")).toBeTruthy();
  expect(screen.getByText("Check the signed text shown here against the original document. A QRed mark overlaps this area and may be hiding the words.")).toBeTruthy();
  expect(view.container.querySelector("image").getAttribute("href")).toBe("blob:original-document");
  expect(card.querySelector(".review-machine-reading")).toBeNull();
  fireEvent.click(screen.getByText("Text recognition details"));
  const readings = view.container.querySelector(".review-rereads").textContent;
  expect(readings).toContain("First reading: 7 not");
  expect(readings).toContain("Current reading: 7");
  expect(screen.getByRole("button", { name: "No difference", exact: true })).toBeTruthy();
  expect(screen.queryByText(/Count unexpected marks as differences, too/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Difference found", exact: true }));
  expect(onDecision).toHaveBeenCalledWith("differs", expect.objectContaining({ detail: 0 }));
  expect(comparison.status).toBe("uncertain");
  expect(page.page).toEqual({ content: signed, status: "VALID", signature_valid: true });
});

it("asks about originality for artwork and extra text while preserving ordered decision values across findings", () => {
  const box = { x0: 20, y0: 30, x1: 120, y1: 50 };
  const changed = { differences: [{ expected: "Amount 7 units", observed: "Amount 9 units", boxes: [box] }] };
  const artwork = { differences: [{ expected: "", observed: "Crest", review: "artwork", boxes: [box] }] };
  const originalArtwork = { differences: [], originalComparison: { words: [], ...artwork } };
  const extra = { differences: [{ expected: "", observed: "Extra", boxes: [box] }] };
  const addedNumber = { differences: [{ expected: "", observed: "7", review: "number", boxes: [box] }] };
  const unreadInk = { differences: [], inkInspection: { regions: [{ bbox: box }], complete: true } };
  const wholePageInspection = { differences: [] };
  const firstReading = { differences: [{ expected: "Amount 7 units", observed: "Amount 9 units", review: "firstReading", boxes: [box] }] };
  const nearbyContext = { differences: [{ expected: "7", observed: "9", context: "7 apples and 7 pears", boxes: [box] }] };
  const cases = [
    changed,
    extra,
    addedNumber,
    { differences: [{ expected: "Amount 7 units", observed: "", boxes: [box] }] },
    unreadInk,
    wholePageInspection,
    { differences: [{ expected: "", observed: "", review: "missingObservation", sourceReading: "Crest", boxes: [box] }] },
    { differences: [{ expected: "", observed: "Crest", review: "sourceConsistent", boxes: [box],
      observations: [{ text: "Crest", before: 65, now: 65 }] }] },
    artwork,
    originalArtwork,
    firstReading,
    nearbyContext,
    changed,
  ];
  const onDecision = vi.fn();
  const values = ["matches", "differs", "unsure"];
  const view = render(<ol />);
  // Artwork and extra text labels describe originality, but their order and decision
  // values must retain the same meaning when moving back to text comparison.
  for (const scenario of cases) {
    const comparison = { status: "uncertain", words: [], ...scenario };
    const items = createReviewItems(comparison);
    expect(items).toHaveLength(1);
    const page = { page: { content: "Amount 7 units", status: "VALID", signature_valid: true },
      comparison, url: "blob:original-document", width: 600, height: 800 };
    const originalPage = structuredClone(page);
    const makeReading = decision => <><ol><ReviewReading page={page} item={items[0]}
      decision={decision} onDecision={onDecision} /></ol>
      <RecognitionDetails item={items[0]} index={0} total={items.length} /></>;
    view.rerender(makeReading());
    const isArtwork = scenario === artwork || scenario === originalArtwork;
    const isExtra = scenario === extra || scenario === addedNumber;
    const originality = isArtwork || isExtra || items[0].difference.review === "sourceConsistent";
    const question = originality ? "Does this look like part of the original document?" : "Is there an actual difference in the text?";
    const labels = originality ? ["Looks original", "Looks added", "Can't tell"] : ["No difference", "Difference found", "Can't tell"];
    const card = view.container.querySelector(".review-reading"), details = view.container.querySelector(".review-machine-reading");
    expect(card.querySelector(".review-machine-reading")).toBeNull();
    if (scenario !== unreadInk && scenario !== wholePageInspection) {
      expect(details).toBeTruthy();
      expect(details.textContent).toContain("Reading 1 of 1");
      expect(details.textContent).toContain(items[0].reason);
    } else {
      expect(details).toBeNull();
      expect(screen.queryByText("Text recognition details")).toBeNull();
    }
    const group = screen.getByRole("group", { name: question });
    const buttons = [...group.querySelectorAll("button")];
    expect(buttons.map(button => button.textContent)).toEqual(labels);
    expect(buttons.map(button => button.className)).toEqual(values.map(value => `review-choice ${value}`));
    expect(screen.getByRole("status").textContent).toBe("No decision recorded.");
    if (originality) {
      if (isArtwork) {
        expect(within(card).getByText("Unclear text or marks")).toBeTruthy();
        expect(screen.getByText("QRed is unsure about this area.")).toBeTruthy();
      }
      expect(screen.queryByText(/Count unexpected marks as differences, too/)).toBeNull();
      expect(screen.queryByRole("group", { name: "Is there an actual difference in the text?" })).toBeNull();
    } else {
      expect(screen.queryByRole("group", { name: "Does this look like part of the original document?" })).toBeNull();
    }
    if (scenario === originalArtwork) {
      expect(card.textContent).toContain("The first reading found this. Check the original photo; contrast enhancement can hide pale marks.");
      expect(details.textContent).not.toContain("The first reading found this.");
    }
    for (const note of items[0].notes) {
      expect(card.textContent.split(note)).toHaveLength(2);
      expect(details?.textContent || "").not.toContain(note);
    }
    if (scenario === firstReading) {
      expect(within(card).getByText("The first reading found this wording in the same place. Check the original photo to resolve the disagreement.")).toBeTruthy();
      expect(details.textContent).not.toContain("Check the original photo");
    }
    if (scenario === nearbyContext) {
      expect(card.textContent).toContain("Nearby sealed text: 7 apples and 7 pears");
      expect(details.textContent).not.toContain("Nearby sealed text:");
    }
    if (items[0].difference.sourceReading) {
      expect(within(card).getByText("Reading recorded at sealing")).toBeTruthy();
      expect(within(card).getByText("Crest")).toBeTruthy();
      expect(details.textContent).toContain("Before sealing: Crest");
      expect(details.textContent.match(/Crest/g)).toHaveLength(1);
    }
    if (items[0].difference.review === "sourceConsistent") {
      expect(card.textContent).toContain("Possible extra text");
      expect(card.textContent).toContain("QRed read the same marks here before sealing");
      expect(details.textContent).toContain("Before sealing: Crest (65/100)");
      expect(details.textContent).toContain("Now: Crest (65/100)");
    }
    if (isExtra) {
      expect(within(card).getByText("Possible extra text")).toBeTruthy();
      expect(card.textContent).toContain("Logos and graphics");
      expect(card.textContent).not.toContain("Sealed text:");
      expect(view.container.textContent).not.toContain("no corresponding text");
      expect(details.textContent).toContain("Photo reading: " + scenario.differences[0].observed);
    }
    for (const [index, label] of labels.entries()) {
      fireEvent.click(screen.getByRole("button", { name: label, exact: true }));
      expect(onDecision).toHaveBeenLastCalledWith(values[index], expect.objectContaining({ detail: 0 }));
      view.rerender(makeReading(values[index]));
      const selected = screen.getByRole("button", { name: label, exact: true });
      expect(selected.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("status").textContent).toBe(`Recorded: ${label}. Select again to clear.`);
      fireEvent.click(selected);
      expect(onDecision).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ detail: 0 }));
      view.rerender(makeReading());
      expect(screen.getByRole("status").textContent).toBe("No decision recorded.");
      expect(page).toEqual(originalPage);
    }
  }
});


it("retains sealing-time OCR details when no current or alternate reading was available", () => {
  const item = { id: "prior-only", inspection: true, reason: "Sealing-time reading not found", notes: [],
    difference: { sourceReading: "Harbor crest" }, readings: [] };
  const view = render(<RecognitionDetails item={item} index={1} total={3} />);
  const details = view.container.querySelector(".review-machine-reading");
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByText("Text recognition details"));
  expect(within(details).getByRole("heading", { name: "Reading 2 of 3" })).toBeTruthy();
  expect(details.textContent).toContain("Before sealing, OCR read this line as Harbor crest.");
  expect(details.textContent).not.toContain("Photo reading:");
});

// An ambiguous caption must stay reviewable even after the link decodes.
// The reference shown here is the standard label, never authenticated prose.
it("distinguishes a QR marking from a caption and keeps the observed spelling in recognition details", () => {
  const box = { x0: 30, y0: 10, x1: 70, y1: 50 };
  const comparison = { status: "uncertain", words: [], differences: [], markings: [
    { observed: "ru", boxes: [box] },
    { observed: "Verify at gred.org", boxes: [{ x0: 10, y0: 60, x1: 95, y1: 70 }], navigationCaption: true },
  ] };
  const items = createReviewItems(comparison), onDecision = vi.fn();
  const page = { page: { content: "Statement", signature_valid: true }, comparison,
    url: "blob:statement", width: 600, height: 800 };
  const reading = index => <><ol><ReviewReading page={page} item={items[index]} onDecision={onDecision} /></ol>
    <RecognitionDetails item={items[index]} index={index} total={items.length} /></>;
  const view = render(reading(0));
  expect(screen.getByRole("group", { name: "Does this look like part of the QRed marking?" })).toBeTruthy();
  expect(view.container.textContent).not.toContain("Verify at");
  fireEvent.click(screen.getByRole("button", { name: "Looks added" }));
  expect(onDecision).toHaveBeenCalledWith("differs", expect.anything());
  view.rerender(reading(1));
  const card = view.container.querySelector(".review-reading");
  expect(card.textContent).toContain("Standard caption");
  expect(card.textContent).toContain("Verify at qred.org");
  expect(card.textContent).not.toContain("gred.org");
  expect(card.textContent).not.toContain("Sealed text:");
  expect(view.container.querySelector(".review-machine-reading").textContent).toContain("Photo reading: Verify at gred.org");
  expect(within(card).getByRole("group", { name: "Is the wording in the photo different?" })).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Can't tell" }));
  expect(onDecision).toHaveBeenLastCalledWith("unsure", expect.anything());
  expect(comparison.status).toBe("uncertain");
});

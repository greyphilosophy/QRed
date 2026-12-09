/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewReading } from "./ReviewReading.jsx";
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
  const view = render(<ol><ReviewReading page={page} item={items[0]} onDecision={onDecision} /></ol>);
  const reference = view.container.querySelector(".review-sealed-text .review-reference");
  expect(reference?.textContent).toBe("Amount 7 units");
  expect(view.container.querySelector(".review-sealed-text").textContent).toContain("Sealed text:");
  expect(screen.getByText("QRed mark overlaps text")).toBeTruthy();
  expect(screen.getByText("Check the signed text shown here against the original document. A QRed mark overlaps this area and may be hiding the words. Count unexpected marks as differences, too.")).toBeTruthy();
  expect(view.container.querySelector("image").getAttribute("href")).toBe("blob:original-document");
  fireEvent.click(screen.getByText("Why this was flagged"));
  const readings = view.container.querySelector(".review-rereads").textContent;
  expect(readings).toContain("First reading: 7 not");
  expect(readings).toContain("Current reading: 7");
  expect(screen.getByRole("button", { name: "No difference", exact: true })).toBeTruthy();
  expect(screen.getByText(/Count unexpected marks as differences, too/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Difference found", exact: true }));
  expect(onDecision).toHaveBeenCalledWith("differs", expect.objectContaining({ detail: 0 }));
  expect(comparison.status).toBe("uncertain");
  expect(page.page).toEqual({ content: signed, status: "VALID", signature_valid: true });
});

it("uses an artwork-specific question while preserving ordered decision values across findings", () => {
  const box = { x0: 20, y0: 30, x1: 120, y1: 50 };
  const changed = { differences: [{ expected: "Amount 7 units", observed: "Amount 9 units", boxes: [box] }] };
  const artwork = { differences: [{ expected: "", observed: "Crest", review: "artwork", boxes: [box] }] };
  const originalArtwork = { differences: [], originalComparison: { words: [], ...artwork } };
  const extra = { differences: [{ expected: "", observed: "Extra", boxes: [box] }] };
  const cases = [
    changed,
    extra,
    { differences: [{ expected: "Amount 7 units", observed: "", boxes: [box] }] },
    { differences: [], inkInspection: { regions: [{ bbox: box }], complete: true } },
    { differences: [] },
    { differences: [{ expected: "", observed: "", review: "missingObservation", sourceReading: "Crest", boxes: [box] }] },
    { differences: [{ expected: "", observed: "Crest", review: "sourceConsistent", boxes: [box],
      observations: [{ text: "Crest", before: 65, now: 65 }] }] },
    artwork,
    originalArtwork,
    changed,
  ];
  const onDecision = vi.fn();
  const values = ["matches", "differs", "unsure"];
  const view = render(<ol />);
  // Artwork labels can describe originality, but their order and decision
  // values must retain the same meaning when moving back to text comparison.
  for (const scenario of cases) {
    const comparison = { status: "uncertain", words: [], ...scenario };
    const items = createReviewItems(comparison);
    expect(items).toHaveLength(1);
    const page = { page: { content: "Amount 7 units", status: "VALID", signature_valid: true },
      comparison, url: "blob:original-document", width: 600, height: 800 };
    const originalPage = structuredClone(page);
    const makeReading = decision => <ol><ReviewReading page={page} item={items[0]}
      decision={decision} onDecision={onDecision} /></ol>;
    view.rerender(makeReading());
    const isArtwork = scenario === artwork || scenario === originalArtwork;
    const question = isArtwork ? "Does this look like part of the original document?" : "Is there an actual difference in the text?";
    const labels = isArtwork ? ["Looks original", "Looks added", "Can't tell"] : ["No difference", "Difference found", "Can't tell"];
    const group = screen.getByRole("group", { name: question });
    const buttons = [...group.querySelectorAll("button")];
    expect(buttons.map(button => button.textContent)).toEqual(labels);
    expect(buttons.map(button => button.className)).toEqual(values.map(value => `review-choice ${value}`));
    expect(screen.getByRole("status").textContent).toBe("No decision recorded.");
    if (isArtwork) {
      expect(screen.getByText("Unclear text or marks")).toBeTruthy();
      expect(screen.getByText("QRed is unsure about this area.")).toBeTruthy();
      expect(screen.queryByText(/Count unexpected marks as differences, too/)).toBeNull();
      expect(screen.queryByRole("group", { name: "Is there an actual difference in the text?" })).toBeNull();
    } else {
      expect(screen.queryByRole("group", { name: "Does this look like part of the original document?" })).toBeNull();
    }
    if (scenario === originalArtwork) {
      expect(view.container.querySelector(".review-machine-reading").textContent).toContain(
        "The first reading found this. Check the original photo; contrast enhancement can hide pale marks.");
      expect(view.container.querySelector(".review-sealed-text").textContent).not.toContain("The first reading found this.");
    }
    if (scenario === extra) {
      expect(screen.getByText("(no corresponding text in the seal)", { selector: ".review-sealed-text .review-text" })).toBeTruthy();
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

/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewReading } from "./ReviewReading.jsx";
import { createReviewItems } from "./reviewFindings.js";

afterEach(cleanup);

it("shows the authenticated passage and both panel readings while retaining inspection decisions", () => {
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
  expect(screen.getByText("Check the signed text shown here against the original document. A QRed mark overlaps this area and may be hiding the words.")).toBeTruthy();
  expect(view.container.querySelector("image").getAttribute("href")).toBe("blob:original-document");
  fireEvent.click(screen.getByText("Why this was flagged"));
  const readings = view.container.querySelector(".review-rereads").textContent;
  expect(readings).toContain("First reading: 7 not");
  expect(readings).toContain("Current reading: 7");
  expect(screen.getByRole("button", { name: "No discrepancy seen", exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Matches sealed text", exact: true })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Concern found", exact: true }));
  expect(onDecision).toHaveBeenCalledWith("differs");
  expect(comparison.status).toBe("uncertain");
  expect(page.page).toEqual({ content: signed, status: "VALID", signature_valid: true });
});

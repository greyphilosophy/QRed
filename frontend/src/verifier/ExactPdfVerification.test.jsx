/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ExactPdfVerification } from "./ExactPdfVerification.jsx";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const proof = (file, pages = 2) => ({ status: "matched", verifiedFile: file, originalPages: 1, finalPages: pages });

it("renders only the returned authenticated Blob, without OCR counts or a review queue", async () => {
  const authenticated = new Blob(["authenticated PDF"]), image = new Blob(["page pixels"]);
  const renderPage = vi.fn().mockResolvedValue(image), revoke = vi.fn();
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:authenticated"), revokeObjectURL: revoke });
  const view = render(<ExactPdfVerification proof={proof(authenticated)} renderPage={renderPage} />);
  await screen.findByAltText("Authenticated PDF page 1 of 2");
  expect(screen.getByRole("region", { name: "PDF file verification" }).dataset.status).toBe("matched");
  expect(screen.getByRole("region", { name: "Verification outcome" }).dataset.outcome).toBe("exact");
  expect(screen.getByRole("heading", { name: "Exact PDF verified" })).toBeTruthy();
  expect(screen.getByText("1 original page + 1 seal sheet")).toBeTruthy();
  expect(renderPage).toHaveBeenCalledWith(authenticated, 1, expect.any(AbortSignal));
  expect(document.querySelector(".photo-differences")).toBeNull();
  expect(screen.queryByText(/OCR matches/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next PDF page" }));
  await screen.findByAltText("Authenticated PDF page 2 of 2");
  expect(screen.getByRole("group", { name: "PDF pages" }).textContent).toContain("of 2 · Seal sheet");
  expect(renderPage).toHaveBeenLastCalledWith(authenticated, 2, expect.any(AbortSignal));
  expect(revoke).toHaveBeenCalledWith("blob:authenticated");
  view.unmount();
  expect(revoke).toHaveBeenCalledTimes(2);
});

it("leaves the owning verifier's clear action as the single clear control", async () => {
  const finish = vi.fn(), renderPage = vi.fn().mockResolvedValue(new Blob(["image"]));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:page", revokeObjectURL: vi.fn() });
  render(<div><button type="button" onClick={finish}>Finish &amp; clear</button>
    <ExactPdfVerification proof={proof(new Blob(["authenticated"]), 1)} onFinish={finish} renderPage={renderPage} />
  </div>);
  await screen.findByAltText("Authenticated PDF page 1 of 1");
  expect(screen.getAllByRole("button", { name: "Finish & clear", exact: true })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear", exact: true }));
  expect(finish).toHaveBeenCalledOnce();
});

it("does not display a late preview from replaced authenticated bytes", async () => {
  const oldFile = new Blob(["old"]), nextFile = new Blob(["next"]);
  let finish;
  const renderPage = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(new Blob(["new image"]));
  const create = vi.fn(() => "blob:new");
  vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: vi.fn() });
  const view = render(<ExactPdfVerification proof={proof(oldFile)} renderPage={renderPage} />);
  await waitFor(() => expect(renderPage).toHaveBeenCalledOnce());
  view.rerender(<ExactPdfVerification proof={proof(nextFile)} renderPage={renderPage} />);
  await screen.findByAltText("Authenticated PDF page 1 of 2");
  await act(async () => finish(new Blob(["old image"])));
  expect(create).toHaveBeenCalledOnce();
  expect(renderPage.mock.calls[0][2].aborted).toBe(true);
});

it("keeps navigation constant-size for a large authenticated page count", async () => {
  const renderPage = vi.fn().mockResolvedValue(new Blob(["image"]));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:page", revokeObjectURL: vi.fn() });
  render(<ExactPdfVerification proof={proof(new Blob(["large PDF"]), 1_000_000)} renderPage={renderPage} />);
  await screen.findByAltText("Authenticated PDF page 1 of 1000000");
  expect(document.querySelectorAll("option")).toHaveLength(0);
  expect(screen.getAllByRole("button")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Download review report (JSON)" })).toBeTruthy();
  fireEvent.change(screen.getByRole("spinbutton", { name: "PDF page" }), { target: { value: "1000001" } });
  expect(renderPage).toHaveBeenCalledOnce();
});

it("shows the authenticated account for the matched PDF without a review step and drops unrelated records", async () => {
  const renderPage = vi.fn().mockResolvedValue(new Blob(["preview"]));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:page", revokeObjectURL: vi.fn() });
  const page = { status: "VALID", signature_valid: true, identity_authenticated: true, metadata_authenticated: true,
    record_id: "S-matched", timestamp: "2026-11-02T12:00:00Z", identity: { provider: "google", name_source: "google",
      name: "Rowan Example", email: "rowan@example.org", subject: "internal-account-id" } };
  const matched = { ...proof(new Blob(["authenticated"]), 1), recordIds: [page.record_id] };
  const view = render(<ExactPdfVerification proof={matched} results={[page]} renderPage={renderPage} />);
  await screen.findByAltText("Authenticated PDF page 1 of 1");
  const signer = screen.getByRole("region", { name: "Signer information" });
  expect(signer.textContent).toContain(page.identity.email);
  expect(signer.textContent).toContain(page.identity.name);
  expect(signer.textContent).toContain("Google");
  expect(signer.textContent).not.toContain(page.identity.subject);
  expect(screen.queryByRole("button", { name: "Continue to page review" })).toBeNull();
  expect(screen.getByRole("group", { name: "Do you recognize this email address?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "No" }));
  expect(screen.getByText(/trusted contact/i)).toBeTruthy();
  expect(screen.getByRole("region", { name: "Verification outcome" }).textContent).toMatch(/check the signer/i);
  expect(screen.getByRole("heading", { name: "Exact PDF verified" })).toBeTruthy();
  expect(renderPage).toHaveBeenCalledOnce();
  view.rerender(<ExactPdfVerification proof={matched} results={[{ ...page, record_id: "S-other" }]} renderPage={renderPage} />);
  expect(screen.queryByRole("region", { name: "Signer information" })).toBeNull();
});

it.each([1, 3])("shows a single page count for an exact %i-page PDF without seal sheets", async pages => {
  const renderPage = vi.fn().mockResolvedValue(new Blob(["preview"]));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:page", revokeObjectURL: vi.fn() });
  const matched = { ...proof(new Blob(["authenticated"]), pages), originalPages: pages };
  render(<ExactPdfVerification proof={matched} renderPage={renderPage} />);
  await screen.findByAltText(`Authenticated PDF page 1 of ${pages}`);
  const result = screen.getByRole("region", { name: "PDF file verification" });
  // With no additional seal sheets, the original and final counts describe the same pages.
  expect(result.textContent).not.toMatch(/original pages?|seal sheets?/i);
  expect(screen.getByRole("region", { name: "Authenticated PDF preview" }).textContent.match(/\d+/g)).toEqual([String(pages)]);
  if (pages === 1) {
    expect(screen.getByRole("heading", { name: "Authenticated PDF · 1 page" })).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
  } else {
    expect(screen.getByRole("group", { name: "PDF pages" }).textContent).toContain("of 3");
  }
});

/* @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReviewHistory } from "./useReviewHistory.js";

const first = { pageId: "private-document-id", index: 0, comparison: { text: "private signed wording" } };
const second = { ...first, index: 1 };
const summary = { ...second, summary: true };
beforeEach(() => window.history.replaceState({ qredNavigation: { depth: 1, from: "home" } }, "", "/#/check"));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("restores reading and summary positions with real Back/Forward without persisting document data", async () => {
  const restore = vi.fn();
  const { result, rerender } = renderHook(({ position }) => useReviewHistory({ active: true, position, onRestore: restore }), {
    initialProps: { position: first },
  });
  const length = window.history.length;
  act(() => result.current(second));
  rerender({ position: second });
  act(() => result.current(summary));
  rerender({ position: summary });
  expect(window.history.length).toBe(length + 2);
  expect(window.location.hash).toBe("#/check");
  expect(window.history.state.qredNavigation.depth).toBe(3);
  expect(Object.keys(window.history.state.qredReview)).toEqual(["session", "entry"]);
  expect(JSON.stringify(window.history.state)).not.toContain("private");
  const push = vi.spyOn(window.history, "pushState");
  // Traversal restores the display only; adding entries here would trap Back.
  act(() => window.history.back());
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith(second));
  act(() => window.history.back());
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith(first));
  act(() => window.history.forward());
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith(second));
  act(() => window.history.forward());
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith(summary));
  expect(push).not.toHaveBeenCalled();
});

it("does not add history while inactive and restores when returning from another app view", async () => {
  const restore = vi.fn();
  const { result, rerender } = renderHook(({ active, position }) => useReviewHistory({ active, position, onRestore: restore }), {
    initialProps: { active: false, position: first },
  });
  const length = window.history.length;
  act(() => result.current(second));
  expect(window.history.length).toBe(length);
  expect(window.history.state.qredReview).toBeUndefined();
  rerender({ active: true, position: first });
  act(() => result.current(second));
  rerender({ active: false, position: second });
  act(() => window.history.pushState({ qredNavigation: { depth: 3, from: "check" } }, "", "#/about"));
  const popped = new Promise(resolve => window.addEventListener("popstate", resolve, { once: true }));
  await act(async () => { window.history.back(); await popped; });
  expect(restore).not.toHaveBeenCalled();
  rerender({ active: true, position: second });
  expect(restore).toHaveBeenLastCalledWith(second);
});

it("ignores cleared sessions and review markers copied onto another route", () => {
  const restore = vi.fn();
  const firstMount = renderHook(() => useReviewHistory({ active: true, position: first, onRestore: restore }));
  act(() => firstMount.result.current(second));
  const state = window.history.state;
  act(() => {
    window.history.replaceState(state, "", "#/seal");
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  });
  expect(restore).not.toHaveBeenCalled();
  firstMount.unmount();
  window.history.replaceState(state, "", "#/check");
  renderHook(() => useReviewHistory({ active: true, position: first, onRestore: restore }));
  expect(restore).not.toHaveBeenCalled();
});

it("uses the latest live-session restore callback", async () => {
  const initial = vi.fn(), current = vi.fn();
  const { result, rerender } = renderHook(({ onRestore }) => useReviewHistory({ active: true, position: first, onRestore }), {
    initialProps: { onRestore: initial },
  });
  act(() => result.current(second));
  rerender({ onRestore: current });
  act(() => window.history.back());
  await waitFor(() => expect(current).toHaveBeenLastCalledWith(first));
  expect(initial).not.toHaveBeenCalled();
});

it("lets review navigation continue when the browser refuses history writes", () => {
  const { result } = renderHook(() => useReviewHistory({ active: true, position: first, onRestore: vi.fn() }));
  vi.spyOn(window.history, "pushState").mockImplementation(() => { throw new DOMException("History unavailable", "SecurityError"); });
  expect(() => result.current(second)).not.toThrow();
});

it("discards obsolete capture positions instead of retaining them for later restoration", () => {
  const restore = vi.fn();
  const { result, rerender } = renderHook(({ isValid }) => useReviewHistory({ active: true, position: first, onRestore: restore, isValid }), {
    initialProps: { isValid: () => true },
  });
  act(() => result.current(second));
  const stale = window.history.state;
  rerender({ isValid: () => false });
  rerender({ isValid: () => true });
  act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: stale })));
  expect(restore).not.toHaveBeenCalled();
});

it("discards abandoned Forward entries when review branches after going Back", async () => {
  const restore = vi.fn();
  const { result, rerender } = renderHook(({ position }) => useReviewHistory({ active: true, position, onRestore: restore }), {
    initialProps: { position: first },
  });
  act(() => result.current(second));
  rerender({ position: second });
  act(() => result.current(summary));
  const abandoned = window.history.state;
  act(() => window.history.back());
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith(second));
  act(() => result.current({ ...second, index: 2 }));
  restore.mockClear();
  act(() => {
    window.history.replaceState(abandoned, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: abandoned }));
  });
  expect(restore).not.toHaveBeenCalled();
});

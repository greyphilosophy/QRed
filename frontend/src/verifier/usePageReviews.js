import { useEffect, useRef, useState } from "react";
import { currentReview } from "./reviewFindings.js";

export function usePageReviews(active, pages) {
  const [reviews, setReviews] = useState({});
  const [autoAdvance, setAutoAdvance] = useState(true);
  const advanced = useRef(false);

  function manualNavigation() {
    advanced.current = false;
  }

  useEffect(() => { if (!active) manualNavigation(); }, [active]);

  // Native seals supply the whole collection. Credential PDFs check one page
  // at a time and reconcile the saved decision when that page is read again.
  useEffect(() => {
    if (!pages) return;
    setReviews(previous => {
      const entries = Object.entries(previous);
      if (!entries.length) return previous;
      const byId = new Map(pages.map(page => [page.id, page]));
      const kept = entries.filter(([id, saved]) => {
        const current = byId.get(id);
        return current && currentReview(saved, current) === saved;
      });
      return kept.length === entries.length ? previous : Object.fromEntries(kept);
    });
  }, [pages]);

  function forgetReview(id) {
    setReviews(previous => {
      if (!Object.hasOwn(previous, id)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function saveReview(page, changes) {
    const { id, comparison, captureId, reference } = page;
    setReviews(previous => {
      const saved = currentReview(previous[id], page);
      return { ...previous, [id]: { ...saved, comparison, captureId, reference,
        ...(typeof changes === "function" ? changes(saved) : changes) } };
    });
  }

  function decide(page, item, value, event, next) {
    if (advanced.current && event?.detail > 1) return;
    saveReview(page, saved => ({ decisions: { ...saved.decisions, [item.id]: value } }));
    if (autoAdvance && value !== undefined) {
      next();
      advanced.current = true;
    } else manualNavigation();
  }

  function onAutoAdvanceChange(value) {
    manualNavigation();
    setAutoAdvance(value);
  }

  return { reviews, saveReview, forgetReview, manualNavigation, decide, autoAdvance, onAutoAdvanceChange };
}

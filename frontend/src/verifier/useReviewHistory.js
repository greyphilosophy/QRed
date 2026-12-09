import { useCallback, useEffect, useRef, useState } from "react";

const acceptPosition = () => true;

export function useReviewHistory({ active, position, onRestore, isValid = acceptPosition }) {
  const [session] = useState(() => Math.random().toString(36).slice(2));
  const entries = useRef(new Map()), nextEntry = useRef(0);
  const latest = useRef({ active, position, onRestore, isValid });
  latest.current = { active, position, onRestore, isValid };

  useEffect(() => {
    for (const [id, entry] of entries.current) if (!isValid(entry.position)) entries.current.delete(id);
  }, [isValid]);

  useEffect(() => {
    if (!active) return;
    const restore = () => {
      const marker = window.history.state?.qredReview;
      const entry = marker?.session === session && entries.current.get(marker.entry);
      if (entry && entry.location === window.location.href && latest.current.isValid(entry.position)) {
        latest.current.onRestore(entry.position);
      }
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [active, session]);

  return useCallback(nextPosition => {
    if (!latest.current.active || !latest.current.position || !nextPosition) return;
    const location = window.location.href;
    const remember = value => {
      const entry = ++nextEntry.current;
      entries.current.set(entry, { location, position: value });
      return { session, entry };
    };
    try {
      const state = window.history.state || {};
      const marker = state.qredReview;
      const abandoned = marker?.session === session
        ? [...entries.current.keys()].filter(id => id > marker.entry) : [];
      if (marker?.session === session && entries.current.get(marker.entry)?.location === location) {
        entries.current.set(marker.entry, { location, position: latest.current.position });
      } else {
        window.history.replaceState({ ...state, qredReview: remember(latest.current.position) }, "");
      }
      const nextState = { ...window.history.state, qredReview: remember(nextPosition) };
      if (nextState.qredNavigation) nextState.qredNavigation = {
        ...nextState.qredNavigation, depth: nextState.qredNavigation.depth + 1,
      };
      window.history.pushState(nextState, "");
      for (const id of abandoned) entries.current.delete(id);
    } catch { return; }
  }, [session]);
}

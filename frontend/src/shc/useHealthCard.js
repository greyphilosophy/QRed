import { useCallback, useEffect, useRef, useState } from "react";
import { assembleChunks } from "./chunks.js";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import { verifyHealthCardFile, verifySmartHealthCard } from "./verify.js";

function offerLookup({ issuerName, url, confirm }, controller, setHealthCard) {
  const { signal } = controller;
  let started = false;
  function onCancel() {
    if (signal.aborted) return;
    controller.abort();
    setHealthCard({ state: "error", code: "declined" });
  }
  async function onLookup() {
    if (signal.aborted || started) return;
    started = true;
    setHealthCard({ state: "looking-up", issuerName, url, onCancel });
    try {
      const result = await confirm({ signal });
      if (!signal.aborted) setHealthCard({ state: "verified", result });
    } catch (error) {
      if (!signal.aborted) setHealthCard({ state: "error", code: error?.code ?? "lookup" });
    }
  }
  setHealthCard({ state: "missing-key", issuerName, url, onLookup, onCancel });
}

export function useHealthCard() {
  const [healthCard, setHealthCard] = useState(null);
  const parts = useRef([]);
  const pending = useRef(null);

  const clearHealthCard = useCallback(({ keepParts = false } = {}) => {
    pending.current?.abort();
    if (keepParts && parts.current.length) return;
    parts.current = [];
    setHealthCard(null);
  }, []);
  useEffect(() => () => { pending.current?.abort(); parts.current = []; }, []);

  const checkHealthCard = useCallback(async ({ codes, file }) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const previous = parts.current;
    parts.current = [];
    setHealthCard({ state: "checking" });
    try {
      let result;
      if (file) {
        if (file.size > MAX_HEALTH_CARD_FILE_BYTES) {
          setHealthCard({ state: "error", code: "too-large" });
          return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (controller.signal.aborted) return;
        result = await verifyHealthCardFile(bytes);
      } else {
        const texts = [...new Set(previous.concat(codes))];
        const { received, total, complete } = assembleChunks(texts);
        if (!complete) {
          parts.current = texts;
          setHealthCard({ state: "collecting", received, total });
          return;
        }
        result = await verifySmartHealthCard(texts);
      }
      if (!controller.signal.aborted) setHealthCard({ state: "verified", result });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error?.code === "unknown" && error.lookup) offerLookup(error.lookup, controller, setHealthCard);
      else setHealthCard({ state: "error", code: error?.code });
    }
  }, []);

  return { healthCard, checkHealthCard, clearHealthCard };
}

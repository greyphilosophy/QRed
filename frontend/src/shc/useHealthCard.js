import { useCallback, useEffect, useRef, useState } from "react";
import { assembleChunks } from "./chunks.js";
import { MAX_HEALTH_CARD_FILE_BYTES } from "./limits.js";
import { verifyHealthCardFile, verifySmartHealthCard } from "./verify.js";

export function isHealthCardFile(file) {
  return /\.smart-health-card$/i.test(file.name) || file.type === "application/smart-health-card";
}

export function useHealthCard() {
  const [healthCard, setHealthCard] = useState(null);
  const parts = useRef([]);
  const generation = useRef(0);

  const clearHealthCard = useCallback(({ keepParts = false } = {}) => {
    generation.current++;
    if (keepParts && parts.current.length) return;
    parts.current = [];
    setHealthCard(null);
  }, []);
  useEffect(() => () => { generation.current++; parts.current = []; }, []);

  const checkHealthCard = useCallback(async ({ codes, file }) => {
    const current = ++generation.current;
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
        if (current !== generation.current) return;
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
      if (current === generation.current) setHealthCard({ state: "verified", result });
    } catch (error) {
      if (current === generation.current) setHealthCard({ state: "error", code: error?.code });
    }
  }, []);

  return { healthCard, checkHealthCard, clearHealthCard };
}

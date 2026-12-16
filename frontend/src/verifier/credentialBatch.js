import { isHealthCardScan, isMdocEngagement } from "../qr/qrPayload.js";
import { MAX_HEALTH_CARD_CHUNKS } from "../shc/limits.js";

export function groupCredentials(pages) {
  const entries = [];
  for (const [number, codes] of pages) {
    const chunks = [];
    for (const text of codes) {
      if (isMdocEngagement(text)) return null;
      if (isHealthCardScan([text])) {
        if (!chunks.length) entries.push({ number, text: chunks });
        chunks.push(text);
        if (chunks.length > MAX_HEALTH_CARD_CHUNKS) return null;
      } else entries.push({ number, text });
    }
  }
  return entries;
}

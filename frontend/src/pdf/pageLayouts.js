import { MAX_CHUNKS } from "../sealFormat.js";
import { MAX_PDF_SEALS, recordBudget, recordQrCount } from "../sealBudget.js";
import { signatureAlgorithm } from "../signatureProfile.js";
import { planPageFooter } from "./qrLayout.js";
import { usesSealSheets, usesWatermarks } from "./sealSheets.js";

const overrides = new Set(["watermark", "visible", "pale", "seal-sheets", "legal-footer", "shrink-footer"]);
const MANUAL_SEALS = 1;
export const isManualLayout = mode => mode === "visible" || mode === "pale";

export function minimumFooter(page, mode, options) {
  if (mode !== "legal-footer" && mode !== "shrink-footer") return null;
  const { version, minimumHeader } = recordBudget(options);
  return planPageFooter(page, recordQrCount(minimumHeader + 1, version), mode);
}

export function manualPlacement(version, choices = {}) {
  if (recordBudget({ version, maxPageSeals: MANUAL_SEALS }).fitsHeader) return { conflicts: [] };
  return {
    reason: `${signatureAlgorithm(version)} signatures require multiple QR codes. Manual placement allows only one. Choose an automatic layout or one with appended seal sheets.`,
    conflicts: Object.keys(choices).filter(key => isManualLayout(choices[key].mode)).map(Number),
  };
}

export function snapshotLayouts(layouts = {}) {
  const snapshot = {};
  for (const [key, choice] of Object.entries(layouts)) {
    if (!/^[1-9]\d*$/.test(key) || !overrides.has(choice?.mode)) throw new Error("Invalid PDF page layout.");
    snapshot[key] = { mode: choice.mode, ...(choice.box ? { box: { ...choice.box } } : {}) };
  }
  return snapshot;
}

export function layoutFor(number, defaultLayout, overrides) {
  const choice = overrides?.[number];
  const mode = choice?.mode ?? defaultLayout;
  const manual = isManualLayout(mode);
  const strict = choice?.mode === "watermark";
  const watermark = usesWatermarks(mode);
  const sheets = usesSealSheets(mode);
  const footer = !manual && !strict && !sheets;
  const captureBaseline = mode !== "legal-footer" && mode !== "shrink-footer";
  return {
    mode, choice, manual, strict, watermark, sheets, footer, captureBaseline,
    maxPageSeals: manual ? MANUAL_SEALS : sheets ? MAX_CHUNKS : MAX_PDF_SEALS,
    compactWatermarks: watermark && !sheets,
  };
}

export function resolveLayouts(count, defaultLayout, overrides) {
  const choices = snapshotLayouts(overrides);
  if (Object.keys(choices).some(number => Number(number) > count)) throw new Error("The selected PDF page no longer exists.");
  return Array.from({ length: count }, (_, i) => layoutFor(i + 1, defaultLayout, choices));
}

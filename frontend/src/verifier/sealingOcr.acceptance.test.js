import { describe, expect, it, vi } from "vitest";
import { extractPdfPageTexts } from "../pdf/readPdfText.js";
import { readFileSync } from "node:fs";
import { fixtureManifest, fixtureTimestamp, overlapsEdit, scanAndRead, sealFixture } from "./testSupport/sealingOcrHarness.js";

vi.mock("tesseract.js", async importOriginal => {
  const actual = await importOriginal();
  const { observeWorker } = await import("./testSupport/sealingOcrTrace.js");
  return { ...actual, createWorker: async (...args) => observeWorker(await actual.createWorker(...args)) };
});

// Bounded real-OCR scenarios. Share only the fresh sealed originals;
// every altered PDF is independently scanned, authenticated and photographed.
// Ordinary assertions deliberately expose current product defects. Do not
// bless a nonzero review count, skip failures, or mark the entire pipeline xfail.
const sealed = new Map(), unchanged = new Map();
const getSealed = name => {
  if (!sealed.has(name)) sealed.set(name, sealFixture(name, name === "clear" ? { pageScalingStrategy: "seal-sheets" } : {}));
  return sealed.get(name);
};
const getUnchanged = name => {
  if (!unchanged.has(name)) unchanged.set(name, getSealed(name).then(source => scanAndRead(source)));
  return unchanged.get(name);
};

function noRecognitionHints(workers) {
  expect(workers.length).toBeGreaterThan(0);
  for (const worker of workers) {
    expect(worker.passes.length).toBeGreaterThan(0);
    for (const pass of worker.passes) {
      expect(pass.options).toEqual({});
      expect(Object.keys(pass.parameters).some(key => /whitelist|blacklist|user_words|user_patterns/.test(key))).toBe(false);
      expect(pass.error).toBeUndefined();
      expect(pass.width).toBeGreaterThan(0);
      expect(pass.height).toBeGreaterThan(0);
    }
  }
}

function authenticatedRoundTrip(source, outcome) {
  expect(source.result.ocrUnavailablePages).toEqual([]);
  noRecognitionHints(source.sourceTrace);
  noRecognitionHints(outcome.ocrTrace);
  expect(outcome.scan.failedPages).toEqual([]);
  expect(outcome.scan.missingPages).toEqual([]);
  expect(outcome.page).toMatchObject({ status: "VALID", signature_valid: true, metadata_authenticated: true,
    page_number: 1, page_count: 1, timestamp: fixtureTimestamp });
  const reference = source.references[0];
  expect(outcome.page).toMatchObject({ content: reference.content, page_hash: reference.page_hash,
    record_id: reference.record_id, key_id: reference.key_id });
  expect(outcome.page.evidence).toEqual(reference.evidence);
  // Recover every actually printed payload, including the document bundle
  // when the default route adds a sheet for its navigation instruction.
  const expected = [...(source.result.sheetSeals || []), ...source.result.pageSealStrings.flatMap((seals, index) =>
    source.result.watermarkLayout?.[index] || source.result.footerPages?.includes(index + 1) ? seals : [])];
  expect(new Set(outcome.observedSeals)).toEqual(new Set(expected));
  expect(outcome.preservedPixels).toBe(true);
  expect(outcome.frame).toEqual({ width: 1224, height: 1584 });
  expect(outcome.reading.words.length).toBeGreaterThan(0);
}

describe.each(["clear", "illustrated"])("fresh sealing to final review: %s fictional fixture", name => {
  it("uses real source OCR and optically recovers the newly signed record", async () => {
    const source = await getSealed(name);
    const outcome = await getUnchanged(name);
    authenticatedRoundTrip(source, outcome);
    const fixture = fixtureManifest.fixtures[name];
    const bytes = readFileSync(new URL(`../../../tests/fixtures/sealing-ocr/${fixture.pdf}`, import.meta.url));
    const native = (await extractPdfPageTexts(new File([bytes], fixture.pdf, { type: "application/pdf" })))[0];
    for (const phrase of fixture.graphicPhrases) {
      expect(native).not.toContain(phrase); // Must come from real raster OCR.
      expect(source.references[0].content).toContain(phrase);
    }
    expect(source.references[0].content).toContain(fixture.year.expected);
    expect(source.references[0].content).toContain(fixture.banner.expected);
    if (name === "clear") {
      expect(source.result.sheetCount).toBeGreaterThan(0);
      expect(outcome.scan.originalPages).toEqual([1]);
    } else {
      expect(source.result.watermarkLayout[0].boxes.length).toBeGreaterThan(0);
      expect(source.result.watermarkLayout[0].boxes).toHaveLength(source.result.pageSealStrings[0].length);
    }
  }, 240000);

  it("requires no review when the delivered document is unchanged", async () => {
    const source = await getSealed(name);
    const outcome = await getUnchanged(name);
    authenticatedRoundTrip(source, outcome);
    // Include uncertain words, first/closer reading disagreements, QRed marks
    // and whole-page inspection flags, just like the user-visible review queue.
    expect(outcome.reviews).toEqual([]);
    expect(outcome.comparison.status).toBe("matches");
  }, 240000);
});

it.each([
  { name: "illustrated", kind: "year", expected: /2037/, observed: /2032/ },
  { name: "illustrated", kind: "banner", expected: /Complete/, observed: /Incomplete/ },
  { name: "clear", kind: "removedLine", expected: /Safety briefing completed/, observed: /^$/ },
  { name: "clear", kind: "addition", expected: /^$/, observed: /Additional access approved/ },
])("locates a $kind alteration after authenticating the original $name seal", async ({ name, kind, expected, observed }) => {
  const source = await getSealed(name);
  const outcome = await scanAndRead(source, kind);
  authenticatedRoundTrip(source, outcome);
  expect(outcome.comparison.status).not.toBe("matches");
  const findings = outcome.reviews.filter(item => expected.test(item.difference.expected || "")
    && observed.test(item.difference.observed || ""));
  expect(findings.length, `No specific ${kind} finding: ${JSON.stringify(outcome.reviews)}`).toBeGreaterThan(0);
  expect(findings.some(item => item.difference.boxes?.some(box =>
    overlapsEdit(box, source.fixture[kind], outcome.frame, source.fixture))),
  `The ${kind} finding must be located over the changed text`).toBe(true);
  expect(outcome.page.content).toBe(source.references[0].content);
}, 240000);

it("requires no review for the production navigation panel placed in verified clear source space", async () => {
  const source = await getSealed("clear");
  const outcome = await scanAndRead(source, "navigationClear");
  authenticatedRoundTrip(source, outcome);
  expect(outcome.reading.codes.some(code => code.kind === "navigation" &&
    code.symbol?.data === "HTTPS://QRED.ORG" && code.confirmedNavigationInk)).toBe(true);
  expect(outcome.comparison.status).toBe("matches");
  expect(outcome.reviews).toEqual([]);
}, 240000);

it("finds the authenticated year hidden by a copied QRed navigation panel", async () => {
  const source = await getSealed("clear");
  const pristine = await getUnchanged("clear");
  expect(pristine.reviews).toEqual([]);
  const outcome = await scanAndRead(source, "navigationCover");
  authenticatedRoundTrip(source, outcome);
  expect(outcome.reading.codes.some(code => code.kind === "navigation" &&
    code.symbol?.data === "HTTPS://QRED.ORG")).toBe(true);
  expect(outcome.comparison.status).not.toBe("matches");
  const missing = outcome.reviews.filter(item => /2037/.test(item.difference.expected || "") &&
    !item.difference.observed);
  expect(missing.length, "The hidden year must be identified, not just the added QR artwork").toBeGreaterThan(0);
  const [x, y, width, height] = source.fixture.year.box;
  const sx = outcome.frame.width / source.fixture.pageWidth;
  const sy = outcome.frame.height / source.fixture.pageHeight;
  // A missing word may use its signed row's box. It must still point to this
  // year field, with a bounded row-sized region rather than a whole-page alert.
  expect(missing.some(item => item.difference.boxes?.some(box =>
    box.x0 < (x + width) * sx && box.x1 > x * sx &&
    box.y0 < (y + height) * sy && box.y1 > y * sy &&
    box.x1 - box.x0 < outcome.frame.width / 2 &&
    box.y1 - box.y0 < outcome.frame.height / 8))).toBe(true);
}, 240000);

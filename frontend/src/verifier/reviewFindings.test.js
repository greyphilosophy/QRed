import { expect, it } from "vitest";
import { changedCharacters, createReviewItems, currentReview, reviewCounts, sealedPassage } from "./reviewFindings.js";
import { comparePhotoText } from "./photoTextComparison.js";
import { comparePageReading } from "./photoReading.js";

it("shares one decision only when the PDF layer and seal conflict with the same reading in the same place", () => {
  const change = { expected: "2037", observed: "2032", boxes: [{ x0: 20, x1: 80, y0: 20, y1: 40 }] };
  const items = createReviewItems({ words: [], differences: [change], pdfLayer: { items: [
    { layer: true, difference: change },
    { layer: true, difference: { ...change, expected: "2038" } },
    { layer: true, difference: { ...change, boxes: [{ x0: 20, x1: 80, y0: 120, y1: 140 }] } },
  ] } });
  expect(items).toHaveLength(3);
  expect(items.filter(item => item.pdfConflict)).toHaveLength(1);
  expect(items[0].notes.join(" ")).toContain("Possible hidden PDF text");
});

const box = { x0: 10, y0: 20, x1: 80, y1: 40 };
const comparison = overrides => ({ differences: [], words: [], ...overrides });

it("keeps an unplaced independent reading as an inspection without inventing a first-reading conflict", () => {
  const result = comparison({ retryReviews: [{ readingOrder: true, original: "", observed: "Orientation Complete", boxes: [box] }] });
  const items = createReviewItems(result);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ reason: "Reading location needs review", inspection: true,
    difference: { observed: "Orientation Complete", boxes: [box] } });
  expect(items[0].difference.expected).toBeUndefined();
  expect(items[0].readings).toBeUndefined();
});

it("retains extra ink inspections and incomplete coverage independently of existing text differences", () => {
  const result = comparison({ differences: [{ expected: "2017", observed: "2012", boxes: [box] }],
    inkInspection: { regions: [{ bbox: box }], complete: false } });
  const items = createReviewItems(result);
  expect(items).toHaveLength(3);
  expect(items[0].reason).toBe("Number or date");
  expect(items[1].reason).toBe("Unread text or marks");
  expect(items[1].difference).toEqual({ boxes: [box] });
  expect(items[2].id).toBe("ink-incomplete");
  expect(reviewCounts(items, Object.fromEntries(items.map(item => [item.id, "matches"]))))
    .toMatchObject({ reviewed: 3, matches: 3, pending: 0 });
  expect(result.inkInspection.complete).toBe(false);
  expect(result.differences[0].observed).toBe("2012");
});

it("keeps faint additions, unlocated readings and spacing in the review queue", () => {
  const result = comparison({ differences: [
    { expected: "now here", observed: "nowhere", spacing: true, wordIndices: [0] },
    { expected: "2027", observed: "2022", wordIndices: [1] },
  ], words: [{ sourceIndex: 0, bbox: box, status: "uncertain" },
    { sourceIndex: 1, bbox: box, status: "different" },
    { sourceIndex: 2, text: "Approved", bbox: null, status: "uncertain", agrees: true }],
  originalComparison: comparison({ differences: [{ expected: "", observed: "Paid", boxes: [{ ...box, y0: 60, y1: 80 }] }] }),
  contrastAssisted: true });
  const items = createReviewItems(result);
  expect(items).toHaveLength(5);
  expect(items[0].difference.expected).toBe("2027");
  expect(items.map(item => item.difference.observed)).toContain("Paid");
  expect(items.map(item => item.reason)).toContain("Word spacing");
  expect(items.find(item => item.difference.observed === "Approved").inspection).toBe(false);
  expect(items.at(-1).reason).toBe("Pale text and marks");
  expect(reviewCounts(items, { [items[0].id]: "unsure" })).toMatchObject({ reviewed: 1, pending: 4, unsure: 1 });
});

it("checks sealed wording and missing sealing-time observations before even a numeric addition", () => {
  const result = comparison({ differences: [
    { observed: "900", expected: "" },
    { expected: "Due Friday", observed: "" },
    { expected: "New Town", observed: "NewTown", spacing: true },
    { expected: "", observed: "", review: "missingObservation", sourceReading: "Crest" },
  ], originalComparison: comparison({ differences: [{ expected: "2027", observed: "2022" }] }),
  markings: [{ observed: "Verify at qred.org", navigationCaption: true }],
  navigationOverlaps: [{ expected: "Paid", boxes: [box] }],
  inkInspection: { regions: [{ bbox: box }], complete: false } });
  expect(createReviewItems(result).map(item => item.id)).toEqual([
    "original-0", "current-1", "current-3", "navigation-overlap-0", "current-2",
    "current-0", "ink-0", "ink-incomplete", "marking-0",
  ]);
});

it("shares duplicate locations while retaining the conflicting reread evidence", () => {
  const difference = { expected: "03-14-27", observed: "03-14-29", boxes: [box] };
  const result = comparison({ differences: [difference], originalComparison: comparison({ differences: [difference] }),
    retryReviews: [{ dateField: true, signedDate: difference.expected, original: difference.observed,
      observed: difference.expected, boxes: [box] }] });
  const items = createReviewItems(result);
  expect(items).toHaveLength(1);
  expect(items[0].readings.map(reading => reading.text)).toEqual(["03-14-29", "03-14-27"]);
  expect(items[0].notes.join(" ")).toContain("first reading");
  expect(result.differences[0]).toEqual(difference);
});

it("shares missing punctuation across passes only at the same signed position", () => {
  const missing = { expected: ":", observed: "", wordIndices: [], context: "A : B :", referenceStart: 2 };
  const differences = [missing, { ...missing, referenceStart: 6 }, { ...missing, context: "C : D" }];
  for (const boxes of [[], [box]]) {
    const findings = differences.map(d => ({ ...d, boxes }));
    const result = comparison({ differences: findings, originalComparison: comparison({ differences: findings }) });
    expect(createReviewItems(result).map(item => item.difference)).toEqual(findings);
  }
  const unlocated = { expected: ":", observed: "", wordIndices: [] };
  expect(createReviewItems(comparison({ differences: [unlocated, unlocated] }))).toHaveLength(2);
});

it("does not merge equal wording at different locations or invent a signed reference", () => {
  const items = createReviewItems(comparison({ differences: [
    { expected: "12", observed: "72", boxes: [box] },
    { expected: "12", observed: "72", boxes: [{ ...box, y0: 80, y1: 100 }] },
  ], retryReviews: [{ original: "Tota", observed: "Total", boxes: [box] }] }));
  expect(items).toHaveLength(3);
  expect(items[2].inspection).toBe(true);
  expect(items[2].difference.expected).toBeUndefined();
});

it("invalidates observations after a new capture, reference, or text-reading result", () => {
  const page = { captureId: "a", reference: "signed-a", comparison: comparison({}) };
  const saved = { ...page, index: 2, decisions: { first: "matches" } };
  expect(currentReview(saved, page)).toBe(saved);
  for (const change of [{ captureId: "b" }, { reference: "signed-b" }, { comparison: comparison({}) }, { comparison: null }])
    expect(currentReview(saved, { ...page, ...change })).toEqual({ index: 0, decisions: {} });
});

it.each([["PARK", "PARE", "K", "E"], ["2027", "2022", "7", "2"],
  ["123.45", "923.45", "1", "9"], ["now here", "nowhere", " ", ""], ["A😀B", "A😃B", "😀", "😃"]])(
  "highlights the actual changed characters in %s and %s", (expected, observed, removed, added) => {
    const parts = changedCharacters(expected, observed);
    expect(parts.expected.filter(p => p.changed).map(p => p.text).join("")).toBe(removed);
    expect(parts.observed.filter(p => p.changed).map(p => p.text).join("")).toBe(added);
    expect(parts.expected.map(p => p.text).join("")).toBe(expected);
    expect(parts.observed.map(p => p.text).join("")).toBe(observed);
  });

it("bounds work for long OCR fragments and preserves all original characters", () => {
  const prefix = "a".repeat(1000), suffix = "b".repeat(1000);
  const parts = changedCharacters(prefix + "7" + suffix, prefix + "2" + suffix);
  expect(parts.expected).toEqual([{ text: prefix, changed: false }, { text: "7", changed: true }, { text: suffix, changed: false }]);
});

it("shows the complete sealed line while keeping the disputed characters separate", () => {
  const source = "Invoice 1042\nApproved total 123.45\nPayment due Friday";
  expect(sealedPassage({ expected: "123.45", observed: "923.45", context: source }, source))
    .toEqual({ before: "Approved total ", expected: "123.45", after: "" });
  const longLine = "Original wording ".repeat(12) + "123.45" + " with exact punctuation!";
  expect(sealedPassage({ expected: "123.45", context: longLine.slice(-90) }, longLine))
    .toEqual({ before: "Original wording ".repeat(12), expected: "123.45", after: " with exact punctuation!" });
});

it("uses the supplied sealed context to distinguish repeated values", () => {
  const source = "First amount 100\nSecond amount 100 due";
  expect(sealedPassage({ expected: "100", context: "Second amount 100 due" }, source))
    .toEqual({ before: "Second amount ", expected: "100", after: " due" });
  expect(sealedPassage({ expected: "100", context: source }, source))
    .toEqual({ before: "", expected: "100", after: "" });
  expect(sealedPassage({ expected: "100" }, source))
    .toEqual({ before: "", expected: "100", after: "" });
});

it("does not invent sealed wording from an extra reading or a partial token", () => {
  expect(sealedPassage({ expected: "", observed: "Paid" }, "Approved total 123.45"))
    .toEqual({ before: "", expected: "", after: "" });
  expect(sealedPassage({ expected: "1" }, "Invoice 1042"))
    .toEqual({ before: "", expected: "1", after: "" });
  expect(sealedPassage({ expected: "Friday", observed: "Monday" }, "Friday"))
    .toEqual({ before: "", expected: "Friday", after: "" });
});

it("keeps competing OCR fragments of a single table rule in one review, preserving separate additions", () => {
  const word = (text, x0, y0, x1, y1, confidence = 25, lineId = "rule") =>
    ({ text, bbox: { x0, y0, x1, y1 }, confidence, lineId });
  const words = [word("eee", 10, 400, 980, 416), word("rr", 180, 397, 205, 420),
    word("is", 340, 397, 388, 420), word("Wi", 740, 397, 779, 420), word("Paid", 785, 395, 848, 419, 96),
    word("ink", 1010, 397, 1050, 419), word("memo", 660, 430, 730, 451, 48, "body")]
    .map((w, sourceIndex) => ({ ...w, sourceIndex }));
  const extra = (...wordIndices) => ({ expected: "", observed: wordIndices.map(i => words[i].text).join(" "), wordIndices });
  const differences = [extra(2, 3), extra(4), extra(5), extra(6), { ...extra(0, 1), review: "artwork" }];
  const items = createReviewItems(comparison({ words, differences }));
  expect(items.map(item => item.difference.observed)).toEqual(["eee rr is Wi", "Paid", "ink", "memo"]);
  expect(items[0].difference.boxes).toEqual(words.slice(0, 4).map(w => w.bbox));
  expect(items[0].reason).toBe("Possible extra text");
});

// OCR can put the logo and a distant caption on one line. A decision about
// the logo must leave the caption and any added wording open for review.
it("separates distant extra phrases in reading order while retaining each word and its box", () => {
  const word = (text, x0, y0 = 75) => ({ text, confidence: 44, lineId: "header",
    bbox: { x0, y0, x1: x0 + 45, y1: y0 + 12 } });
  const words = [word("Record", 20, 15), word("Spring", 20), word("Valley", 72),
    word("Verify", 650), word("at", 700), word("qred.org", 750), word("VOID", 750, 490)];
  const current = comparePhotoText("Record", words, { width: 800, height: 600 });
  expect(current.differences).toHaveLength(1);
  const result = { ...current, originalComparison: structuredClone(current) };
  const before = structuredClone(result);
  const items = createReviewItems(result);
  expect(items.map(item => item.difference.observed)).toEqual(["Spring Valley", "Verify at qred.org", "VOID"]);
  expect(items.map(item => item.difference.wordIndices)).toEqual([[1, 2], [3, 4, 5], [6]]);
  expect(items.flatMap(item => item.difference.boxes)).toEqual(words.slice(1).map(w => w.bbox));
  expect(items.every(item => item.notes.join(" ").includes("first reading"))).toBe(true);
  expect(reviewCounts(items, { [items[0].id]: "matches", [items[2].id]: "differs" }))
    .toEqual({ total: 3, reviewed: 2, pending: 1, matches: 1, differs: 1, unsure: 0 });
  expect(result).toEqual(before);
});

it("keeps a distant extra number prominent and locates the logo independently at either scale", () => {
  for (const scale of [1, 3]) {
    const word = (sourceIndex, text, x0, x1) => ({ sourceIndex, text, lineId: "banner",
      bbox: { x0: x0 * scale, y0: 100 * scale, x1: x1 * scale, y1: 120 * scale } });
    const words = [word(20, "Logo", 70, 90), word(24, "12", 400, 420), word(25, "USD", 424, 465)];
    const extra = { expected: "", observed: "Logo 12 USD", wordIndices: [20, 24, 25], outsideSignedLines: true };
    const items = createReviewItems(comparison({ words, differences: [extra] }));
    expect(items).toMatchObject([
      { reason: "Number or date", difference: { observed: "12 USD", wordIndices: [24, 25],
        boxes: [words[1].bbox, words[2].bbox], outsideSignedLines: true } },
      { difference: { observed: "Logo", wordIndices: [20], boxes: [words[0].bbox], outsideSignedLines: true } },
    ]);
  }
});

// Locating the QR reclassifies nearby readings as markings. Contrast
// enhancement can hide a word inside that code. A general page warning
// cannot replace the original word's own location and review decision.
it("retains a first-pass QR marking while sharing the repeated caption decision", () => {
  const word = (text, x0, x1, y0) => ({ text, confidence: 96, bbox: { x0, x1, y0, y1: y0 + 20 } });
  const heading = word("Friday", 20, 80, 20), added = word("VOID", 254, 321, 167);
  const caption = [word("Verify", 196, 257, 244), word("at", 265, 281, 246), word("gred.org", 288, 378, 248)];
  const code = { kind: "navigation", x0: 245, y0: 140, x1: 329, y1: 224, symbol: { data: "HTTPS://QRED.ORG", version: 1 } };
  const result = comparePageReading("Friday", {
    words: [heading, ...caption.map(w => ({ ...w, navigationCaption: true }))],
    originalReading: [heading, added, ...caption], contrastAssisted: true, codes: [code],
  }, { width: 600, height: 600 }, undefined, { pageNumber: 1 });
  expect(result.originalComparison.markings.map(m => m.observed)).toEqual(["VOID", "Verify at gred.org"]);
  const items = createReviewItems(result), extra = items.find(i => i.difference.observed === "VOID");
  expect(extra?.difference.boxes).toEqual([added.bbox]);
  const captions = items.filter(i => i.difference.observed === "Verify at gred.org");
  expect(captions).toHaveLength(1);
  expect(captions[0].difference.navigationCaption).toBe(true);
  expect(extra.id).not.toBe(captions[0].id);
  expect(reviewCounts(items, { [extra.id]: "differs" })).toMatchObject({ reviewed: 1, differs: 1, pending: 2 });
});

it("retains a single review for signed replacements or incomplete extra-word evidence", () => {
  const words = [{ sourceIndex: 3, text: "West", bbox: box },
    { sourceIndex: 9, text: "East", bbox: { ...box, x0: 740, x1: 790 } }];
  const extra = { expected: "", observed: "West East", wordIndices: [3, 9] };
  const review = (difference, input = words) => createReviewItems(comparison({ differences: [difference], words: input }));
  expect(review({ ...extra, expected: "North South" })).toHaveLength(1);
  expect(review({ ...extra, observed: "West East PAID" })[0].difference.observed).toBe("West East PAID");
  expect(review(extra, [words[0], { ...words[1], bbox: null }])[0].difference.observed).toBe("West East");
  expect(review({ ...extra, review: "artwork" }).map(i => [i.difference.wordIndices, i.inspection]))
    .toEqual([[[3], true], [[9], true]]);
});

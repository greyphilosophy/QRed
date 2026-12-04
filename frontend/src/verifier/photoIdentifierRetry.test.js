import { expect, it } from "vitest";
import { applyTextRetries, planTextRetries } from "./photoOcrRetry.js";
import { completeIdentifierReading, identifierRetry } from "./photoIdentifierRetry.js";
import { compareLocatedPhotoText } from "./photoTextLayout.js";

const dimensions = { width: 1224, height: 1584 };
const word = (text, x0, x1, confidence = 96) => ({ text, confidence,
  bbox: { x0, x1, y0: 1321, y1: 1338 }, lineId: "line" });
const makeLine = text => ({ text, bbox: { x0: 64, x1: 970, y0: 1315, y1: 1341 },
  polygon: [{ x: 64, y: 1315 }, { x: 970, y: 1315 }, { x: 970, y: 1341 }, { x: 64, y: 1341 }] });

it.each([
  ["cquinn7@quarry.example", "cquinnz@quarry.example", "email"],
  ["https://quarry.example/item7", "https://quarry.example/itemz", "url"],
])("isolates one weak identifier, keeping a better but changed reading visible: %s", (signed, first, kind) => {
  const words = [word("Contact", 64, 129), word(first, 729, 923, 57)], line = makeLine(`Contact ${signed}`);
  const compare = list => compareLocatedPhotoText(line.text, list, dimensions, [line]);
  const [candidate] = planTextRetries(words, compare(words), [line], dimensions);
  expect(candidate).toEqual({ identifierKind: kind, priority: -1, indices: [1], bbox: { x0: 727, x1: 925, y0: 1318, y1: 1342 } });
  const retry = (text, confidence) => applyTextRetries(words, [{ candidate, words: [word(text, 729, 923, confidence)] }], compare);
  expect(retry(signed, 84).words).toEqual(words);
  expect(retry(signed, 86).retryReviews).toEqual([]);
  const observed = signed.replace("7", "2"), changed = retry(observed, 89);
  expect(changed.words[1].text).toBe(observed);
  expect(compare(changed.words).differences.some(d => d.observed === observed)).toBe(true);
  expect(changed.retryReviews).toHaveLength(1);
});

it("retains full rows with missing words, additional ink, multiple disputes or ambiguous association", () => {
  const email = "cquinn7@quarry.example", first = word("cquinnz@quarry.example", 729, 923, 57);
  const words = [word("Contact", 64, 129), first];
  const group = { ...makeLine(`Contact ${email}`), wordIndices: [0, 1] };
  const plan = (observed, row, disputed = [1]) => identifierRetry(observed, row, new Set(disputed), dimensions);
  expect(plan(words, { ...group, text: `Do not contact ${email}` })).toBeNull();
  expect(plan([...words, word("VOID", 932, 969, 40)], { ...group, wordIndices: [0, 1, 2] }, [1, 2])).toBeNull();
  expect(plan(words, { ...group, ambiguousAssignment: true })).toBeNull();
  expect(plan(words, group, [0, 1])).toBeNull();
  expect(plan([words[0], { ...first, confidence: 90 }], group)).toBeNull();
  // A neighboring dot intrudes into the proposed padding: keep the full row.
  expect(plan([...words, word(".", 924, 928)], group)).toBeNull();
});

it("does not let a truncated, split, moved or malformed closer token replace the complete first identifier", () => {
  const first = word("cquinnz@quarry.example", 729, 923, 57), correct = word("cquinn7@quarry.example", 729, 923, 92);
  const accept = read => completeIdentifierReading({ identifierKind: "email" }, first, read, b => b);
  expect(accept([correct])).toEqual([correct]);
  expect(accept([{ ...correct, bbox: { ...correct.bbox, x0: 735 } }])).toEqual([]);
  expect(accept([correct, word("VOID", 932, 969)])).toEqual([]);
  expect(accept([{ ...correct, text: "quarry.example" }])).toEqual([]);
});

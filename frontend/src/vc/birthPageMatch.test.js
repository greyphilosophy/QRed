import { expect, it } from "vitest";
import { matchBirthFields } from "./birthPageMatch.js";

const birth = { id: "birthDate", label: "Date of birth", value: "2023-10-05" };
const person = { id: "name", label: "Name", value: "Tim Doe" };
const mother = { id: "parent0", label: "Mother", value: "Jane Doe" };
const father = { id: "parent1", label: "Father", value: "John Doe" };
function line(y, text, x = 5, confidence = 96) {
  return text.split(" ").map(part => {
    const bbox = { x0: x, y0: y, x1: x + part.length * 6, y1: y + 10 };
    x = bbox.x1 + 4;
    return { text: part, bbox, confidence };
  });
}
const match = (fields, ...lines) => matchBirthFields(fields, { words: lines.flat(), width: 800, height: 1000 });

it("locates the changed birth year beside the label in a separate column despite a matching date elsewhere", () => {
  const original = line(400, "2023-10-05", 160), altered = line(400, "2022-10-05", 160);
  const headings = [line(400, "DATE OF BIRTH:"), line(100, "2023-10-05"), line(600, "Date issued: 2023-10-05")];
  expect(match([birth], ...headings, original)).toEqual([
    { ...birth, observed: birth.value, status: "match", boxes: [original[0].bbox] },
  ]);
  expect(match([birth], ...headings, altered)).toEqual([
    { ...birth, observed: "2022-10-05", status: "different", boxes: [altered[0].bbox] },
  ]);
});

it("keeps a changed date joined to its label and ignores the same digits inside a serial", () => {
  const value = line(90, "Date of birth:2022-10-05");
  expect(match([birth], line(10, "2023-10-05"), value)[0]).toMatchObject({
    status: "different", observed: "2022-10-05", boxes: [value.at(-1).bbox],
  });
  expect(match([birth], line(50, "Serial:2023-10-05"))[0].status).toBe("missing");
});

it("finds a date below its heading including every OCR box in a split date", () => {
  const date = line(30, "2022 - 10 - 05");
  expect(match([birth], line(10, "Birth Date"), date, line(80, "2023-10-05"))[0]).toMatchObject({
    observed: "2022-10-05", status: "different", boxes: date.map(word => word.bbox),
  });
});

it("keeps conflicting readings for review even if one of them agrees with the signed value", () => {
  for (const prefix of ["DOB: ", ""]) {
    const changed = line(150, prefix + "2022-10-05");
    expect(match([birth], line(100, prefix + "2023-10-05"), changed)[0]).toMatchObject({
      status: "uncertain", observed: "2022-10-05", alternatives: ["2023-10-05"], boxes: [changed.at(-1).bbox],
    });
  }
});

it("does not confuse another labelled date with an unreadable birth date", () => {
  expect(match([birth], line(0, "DOB: ?"), line(60, "Issued: 2023-10-05"))[0]).toMatchObject({
    status: "missing", observed: "", boxes: [],
  });
  expect(match([birth], line(40, "DOB: 2022-10-05 Issued: 2023-10-05"))[0]).toMatchObject({
    status: "different", observed: "2022-10-05",
  });
});

it("separates dates sharing one line even when OCR fuses a label or attaches punctuation", () => {
  for (const text of ["Issue date: 2023-10-05 DOB:2022-10-05", "Date of birth: 2022-10-05. Filed: 2023-10-05",
    "Registration date 2023-10-05 Date of birth:2022-10-05,"]) {
    const row = line(30, text);
    const reading = match([birth], row)[0];
    expect(reading.observed).toBe("2022-10-05");
    expect(reading.status).not.toBe("match");
    expect(reading.boxes).toEqual([row.find(word => word.text.includes("2022")).bbox]);
  }
  expect(match([birth], line(90, "DOB: 2023-10-05"), line(150, "DOB: 2022-10-05."))[0]).toMatchObject({
    status: "uncertain", observed: "2022-10-05", alternatives: ["2023-10-05"],
  });
  expect(match([birth], line(50, "DOB: illegible other 2023-10-05"))[0].status).toBe("uncertain");
  for (const label of ["Issue date", "Registration date", "Date filed", "Date of registration"]) {
    expect(match([birth], line(50, label + " 2023-10-05"))[0].status).toBe("missing");
  }
});

it("preserves ambiguous date order, weak OCR, and duplicate locations for review", () => {
  expect(match([birth], line(0, "10/05/2023"))[0]).toMatchObject({ status: "uncertain", observed: "10/05/2023" });
  expect(match([birth], line(0, "DOB: 2023-10-05", 5, 30))[0].status).toBe("uncertain");
  expect(match([birth], line(0, "2023-10-05"))[0].status).toBe("uncertain");
  expect(match([person], line(0, "Tim Doe"), line(75, "Tim Doe"))[0].status).toBe("uncertain");
});

it("does not approve text under a blank heading using an exact match in an unrelated footer", () => {
  const fields = match([birth, person], line(30, "DATE OF BIRTH"), line(70, "Name:"),
    line(750, "2023-10-05"), line(780, "Tim Doe"));
  expect(fields.map(field => field.status)).toEqual(["uncertain", "uncertain"]);
  expect(match([person], line(20, "Tim Doe Jr"))[0].status).toBe("uncertain");
});

it("uses name roles even when the expected text is present under the wrong label", () => {
  const changed = match([person, mother, father], line(20, "NAME"), line(40, "Tom Doe"), line(90, "Tim Doe"),
    line(120, "John Doe, mother"), line(150, "Name of father: Jane Doe"));
  expect(changed.map(({ status, observed }) => [status, observed])).toEqual([
    ["different", "Tom Doe"], ["different", "John Doe"], ["different", "Jane Doe"],
  ]);
});

it("never borrows an address token from an already located locality or adjacent column", () => {
  const country = { id: "addressCountry", value: "Utopia" };
  const locality = { id: "addressLocality", value: "Utopia Town" };
  const city = line(100, "Utopia Town, Utopolis 12345");
  const place = line(120, "Utopia");
  const rows = [city, line(100, "Jane Doe, mother", 300)];
  expect(match([country, locality, mother], ...rows, place)).toMatchObject([
    { status: "match", boxes: [place[0].bbox] },
    { status: "match", boxes: city.slice(0, 2).map(word => word.bbox) },
    { status: "match", observed: "Jane Doe" },
  ]);
  expect(match([country, locality], ...rows)[0].status).toBe("missing");
});

it("keeps a near numeric candidate uncertain and rejects substrings, distant joins and invalid boxes", () => {
  const postal = { id: "postalCode", value: "12345" };
  const gender = { id: "gender", value: "Male" };
  expect(match([postal], line(10, "12346"))[0]).toMatchObject({ status: "uncertain", observed: "12346" });
  const result = match([person, postal, gender, birth], line(0, "Tim"), line(0, "Doe", 400),
    line(20, "123456 Female X2023-10-05"), line(40, "2023-10-05", 799));
  expect(result.map(f => f.status)).toEqual(["missing", "missing", "missing", "missing"]);
});

it("rejects oversized observations as a whole instead of dropping later conflicts", () => {
  expect(() => match([birth], Array(4001).fill(line(10, "2023-10-05")[0]))).toThrow(RangeError);
  expect(() => match([birth], line(10, "a".repeat(60001)))).toThrow(RangeError);
});

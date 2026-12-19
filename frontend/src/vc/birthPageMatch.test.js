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

it("uses section headings to assign repeated labels by role even when parents are reordered", () => {
  const fields = [person, { ...father, id: "parent0" }, { ...mother, id: "parent1" },
    { id: "priorName0", value: "John West" }, { id: "priorName1", value: "Jane Smith" }];
  const rows = [line(0, "CHILD INFORMATION"), line(25, "Full name: Tim Doe"),
    line(100, "Mother information"), line(125, "Full name: Jane Doe"), line(150, "Previous name: Jane Smith"),
    line(100, "Father information", 400), line(125, "Full name: John Doe", 400), line(150, "Previous name: John West", 400)];
  expect(match(fields, ...rows).map(f => f.status)).toEqual(Array(5).fill("match"));
  const changed = line(125, "Full name: John Doe");
  rows[3] = changed;
  expect(match(fields, ...rows, line(600, "Jane Doe"))[2]).toMatchObject({
    status: "different", observed: "John Doe", boxes: changed.slice(-2).map(word => word.bbox),
  });
});

it("falls back on unfamiliar layouts and keeps weak or repeated anchors for review", () => {
  const rows = [line(5, "Child information"), line(30, "Name: Tim Doe"), line(150, "Name: Jane Doe")];
  expect(match([person, mother], ...rows, line(125, "Mother information", 5, 40))[1].status).toBe("uncertain");
  expect(match([person, mother], ...rows, line(110, "Mother information"), line(125, "Mother information"))[1].status)
    .toBe("uncertain");
  expect(match([person, mother], line(5, "Other form"), line(30, "Name: Tim Doe"),
    line(90, "Name of mother: Jane Doe")).map(f => f.status)).toEqual(["match", "match"]);
  expect(match([person, mother], ...rows)[0].status).toBe("uncertain");
});

it("requires labels for multiple people and reviews duplicate or ambiguous parent roles", () => {
  expect(match([person, mother], line(0, "Tim Doe"))[0].status).toBe("uncertain");
  const another = { ...mother, id: "parent1" };
  const fields = [mother, another, { id: "priorName0", value: "Jane Smith" }, { id: "priorName1", value: "Jane Smith" }];
  const result = match(fields, line(5, "Child information"), line(80, "Mother information"),
    line(105, "Name: Jane Doe"), line(130, "Previous name: Jane Smith"));
  expect(result.map(f => f.status)).toEqual(Array(4).fill("uncertain"));
});

it("keeps partial layouts uncertain and respects a more specific explicit label", () => {
  const incomplete = match([person, mother], line(5, "Mother information"), line(30, "Name: Tim Doe"));
  expect(incomplete[0].status).toBe("uncertain");
  const complete = match([person, mother], line(5, "Child information"), line(30, "Name: Tim Doe"),
    line(60, "Name of mother: Jane Doe"), line(150, "Father information"));
  expect(complete.map(f => f.status)).toEqual(["match", "match"]);
});

it("keeps v1rc4 sex and gender separate while preserving the earlier sex label for gender", () => {
  const gender = { id: "gender", value: "Male" };
  const fields = [{ ...gender, requireLabel: true }, { id: "sex", value: "M", requireLabel: true }];
  expect(match([gender], line(0, "Sex: Male"))[0].status).toBe("match");
  expect(match(fields, line(0, "Sex: M"), line(40, "Gender: Male")).map(f => f.status)).toEqual(["match", "match"]);
  expect(match(fields, line(0, "Sex: Male"), line(40, "Gender: M")).map(f => f.status)).toEqual(["different", "different"]);
  expect(match(fields, line(0, "Sex: Male"), line(40, "Male")).map(f => f.status)).toEqual(["missing", "different"]);
  const rows = [line(0, "Child information"), line(20, "Sex at birth: M"), line(80, "Mother information")];
  expect(match(fields, ...rows).map(f => f.status)).toEqual(["missing", "match"]);
});

it("compares v1rc4 dates and certificate numbers under their own headings only", () => {
  const fields = [birth, { id: "registrationDate", value: "2023-10-06", requireLabel: true },
    { id: "certificationDate", value: "2023-10-07", requireLabel: true },
    { id: "certificateNumber", value: "00123", requireLabel: true }];
  const rows = [line(0, "Date of birth: 2023-10-05"), line(40, "Date of registration: 2023-10-06"),
    line(80, "Certification date: 2023-10-07"), line(120, "Certificate number: 00123")];
  expect(match(fields, ...rows).map(f => f.status)).toEqual(Array(4).fill("match"));
  expect(match(fields, line(0, "Registration date: 10/06/2023"))[1].status).toBe("uncertain");
  expect(match(fields, line(0, "Registration date: 2023-10-05"), line(40, "Issued: 2023-10-07"),
    line(80, "Certificate number: 00124"), line(140, "00123")).map(f => f.status))
    .toEqual(["missing", "different", "missing", "different"]);
});

it("separates numbered parent surnames and birthplaces from the child's, even in reverse section order", () => {
  const labelled = (id, value) => ({ id, value, requireLabel: true });
  const fields = [labelled("givenName", "Riley"), labelled("p1FamilyName", "Green"),
    labelled("p1BirthSurname", "Smith"), labelled("p1MaidenName", "Stone"),
    labelled("p1AddressRegion", "Ohio"), labelled("p2FamilyName", "Gray"), labelled("p2AddressCountry", "Canada")];
  const printed = [line(0, "Child information"), line(20, "First name: Riley"),
    line(100, "Parent 2"), line(120, "Current last name: Green"), line(140, "Birth country: Canada"),
    line(250, "Parent 1"), line(270, "Last name: Gray"), line(290, "Last name at birth: Stone"),
    line(310, "Maiden name: Smith"), line(330, "State of birth: Ohio")];
  expect(match(fields, ...printed).map(f => f.status))
    .toEqual(["match", "different", "different", "different", "match", "different", "match"]);
  expect(match(fields, line(50, "Parent 1 last name at birth: Smith"))[2].status).toBe("match");
  expect(match(fields, line(50, "Parent 2 last name at birth: Smith"))[2].status).toBe("missing");
  expect(match(fields, line(50, "Parent 1"), line(70, "Last name: Green"))[1].status).not.toBe("match");
});

it("separates issuing state, birth state, filing date and indicators from each other and unrelated text", () => {
  const fields = Object.entries({ issuingState: "Oregon", addressRegion: "Ohio", registrationDate: "2023-10-06",
    deceased: "No", amended: "Yes" }).map(([id, value]) => ({ id, value, requireLabel: true }));
  expect(match(fields, line(0, "State of issuance: Oregon"), line(25, "State of birth: Ohio"),
    line(50, "Filing date: 2023-10-06"), line(75, "Deceased: NO"), line(100, "Amended: YES"))
    .map(f => f.status)).toEqual(Array(5).fill("match"));
  expect(match(fields, line(0, "State of birth: Oregon"), line(25, "Date issued: 2023-10-06"),
    line(50, "Deceased: Yes"), line(100, "No"), line(200, "Amended: No"))
    .map(f => f.status)).toEqual(["missing", "different", "missing", "different", "different"]);
  expect(match(fields, line(0, "Deceased: Unknown"), line(30, "Yes"))[3].status).toBe("uncertain");
  expect(match(fields, line(0, "Amended: Yes"), line(30, "Amended: No"))[4].status).toBe("uncertain");
});

it("keeps an unclear suffix for manual review and preserves the original printed indicator", () => {
  const fields = [{ id: "nameSuffix", value: "III", requireLabel: true }, { id: "amended", value: "Yes", requireLabel: true }];
  expect(match(fields, line(0, "Child suffix: III", 5, 45), line(40, "Amended: YES"))).toMatchObject([
    { status: "uncertain", observed: "III" }, { status: "match", observed: "YES" },
  ]);
});

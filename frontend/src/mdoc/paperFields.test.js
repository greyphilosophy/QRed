import { expect, it } from "vitest";
import { mdocPaperFields } from "./paperFields.js";
import { matchLabelledFields, matchLicenseFront } from "../verifier/credentialFieldMatch.js";
import { licenseCoverage, licenseFrontFields } from "../vc/aamva.js";
import { matchBirthFields } from "../vc/birthPageMatch.js";

const namespace = "org.iso.18013.5.1";
const surname = { namespace, identifier: "family_name", value: "Doe" };
function reading(...lines) {
  const words = lines.flatMap((line, i) => {
    let x = 10;
    return line.split(" ").map(text => {
      const x0 = x, y0 = 50 * i;
      x += 8 * text.length + 5;
      return { text, confidence: 98, bbox: { x0, x1: x - 5, y0, y1: y0 + 15 } };
    });
  });
  return { words, width: 800, height: 900 };
}

it("prefers the corresponding labelled reading over an identical value elsewhere", () => {
  const fields = mdocPaperFields([surname]);
  const match = (...lines) => matchLabelledFields(fields, reading(...lines))[0];
  expect(match("Surname: Poe", "Witness: Doe")).toMatchObject({ observed: "Poe", status: "different" });
  expect(match("Witness: Doe")).toMatchObject({ observed: "Doe", status: "uncertain" });
  expect(match("Surname: Doe", "Surname: Poe").status).toBe("uncertain");
  expect(match("Document number: 42").status).toBe("missing");
});

it("preserves namespace identity and requires review for a shared label", () => {
  const fields = mdocPaperFields([surname, { ...surname, namespace: "org.example" }]);
  expect(new Set(fields.map(field => field.id)).size).toBe(2);
  const matched = matchLabelledFields(fields, reading("Family name: Doe"));
  expect(matched.map(field => field.status)).toEqual(["uncertain", "uncertain"]);
});

it("compares a custom field by its printed label and cannot compare binary display summaries", () => {
  const fields = mdocPaperFields([{ namespace: "org.example", identifier: "record_number", value: "A123" },
    { namespace, identifier: "portrait", value: "Binary data (34 bytes)", comparable: false }]);
  expect(fields).toHaveLength(1);
  expect(matchLabelledFields(fields, reading("Record number:A123"))[0]).toMatchObject({ status: "match", observed: "A123" });
});

// The protected component index here covers DBB only. The public W3C sample
// leaves DBB unsigned, so it cannot exercise this signed date comparison.
const license = licenseCoverage(new Map([["DBB", "10052023"], ["DBD", "10052022"]]), "uACAA");
const mobile = mdocPaperFields([{ namespace, identifier: "birth_date", value: "2023-10-05" }]);
const birth = [{ id: "birthDate", label: "Date of birth", value: "2023-10-05" }];

it.each(["DOB:", "D.O.B.:", "D. O. B.:", "Date of birth:", "Birthdate:"])(
  "locates the original and changed year under %s in each credential's own date format", label => {
    for (const [fields, match, changed] of [
      [license.fields, matchLabelledFields, "10052022"],
      [mobile, matchLabelledFields, "2022-10-05"],
      [birth, matchBirthFields, "2022-10-05"],
    ]) {
      const [{ value, id }] = fields;
      for (const [observed, status] of [[value, "match"], [changed, "different"]]) {
        const page = reading("Date of issue: " + value, label + " " + observed);
        expect(match(fields, page)).toMatchObject([{ id, value, status, observed, boxes: [page.words.at(-1).bbox] }]);
      }
    }
  });

it("keeps printed aliases out of signed values, exposes competing dates and excludes unsigned fields", () => {
  expect(license.canonical).toBe("DBB10052023\n");
  expect(license.unsigned).toMatchObject([{ id: "DBD", value: "10052022" }]);
  const page = reading("DOB: 10052023", "D.O.B.:10052022", "Issue date: 10052022");
  expect(matchLabelledFields(license.fields, page)).toMatchObject([{
    id: "DBB", value: "10052023", observed: "10052022", alternatives: ["10052023"],
    status: "uncertain", boxes: [page.words[2].bbox],
  }]);
  const weak = reading("D.O.B.: 10052023");
  weak.words[1].confidence = 12;
  expect(matchLabelledFields(license.fields, weak)[0].status).toBe("uncertain");
});

it("shares license number aliases while preserving mdoc namespaces and literal values", () => {
  const { fields } = licenseCoverage(new Map([["DAQ", "A.B"]]), "uAgAA");
  const identity = { identifier: "document_number", value: "A.B" };
  const documents = mdocPaperFields([{ ...identity, namespace }, { ...identity, namespace: "org.example" }]);
  for (const label of ["Licence number", "DL No."]) {
    const page = reading(label + ": AB");
    expect(matchLabelledFields(fields, page)).toMatchObject([{ id: "DAQ", status: "different", observed: "AB" }]);
    expect(matchLabelledFields(documents, page)).toMatchObject([{ status: "different" }, { status: "missing" }]);
  }
});

it("formats only barcode dates after recognition and preserves uncertain, competing and altered readings", () => {
  const fields = licenseFrontFields(new Map([["DBB", "04191988"], ["DBA", "20301231"], ["DAQ", "AB123"]]));
  const page = reading("3 DOB: 04/19/1988", "4b EXP: 2030-12-31", "4d DLN: AB-123");
  const check = input => Object.fromEntries(matchLicenseFront(fields, input).map(field => [field.id, field]));
  expect(check(page)).toMatchObject({
    DBB: { status: "match", value: "04191988", displayValue: "04/19/1988" },
    DBA: { status: "match", value: "20301231", displayValue: "2030-12-31" },
    DAQ: { status: "different", value: "AB123", observed: "AB-123" },
  });
  page.words[2].confidence = 40;
  expect(check(page).DBB.status).toBe("uncertain");
  expect(check(reading("DOB: 04/19/1988", "DOB: 04/19/1989")).DBB.status).toBe("uncertain");
  expect(check(reading("DOB: 04/19/1989")).DBB).toMatchObject({ status: "different", displayValue: "04/19/1988" });
  expect(check(reading("DOB: 19/04/1988")).DBB.status).toBe("different");
  expect(check(reading("DOB: 04/19/88")).DBB.status).toBe("different");
});

it("matches new license labels independently and flags an altered address digit", () => {
  const disclosed = [
    ["resident_address", "123 Main"], ["resident_state", "WA"], ["resident_postal_code", "98520"],
    ["issuing_authority", "Utopia"], ["height", "173"], ["eye_colour", "green"],
  ].map(([identifier, value]) => ({ namespace, identifier, value }));
  const fields = mdocPaperFields(disclosed);
  const compare = number => matchLabelledFields(fields, reading("Address: " + number + " Main",
    "State: WA", "ZIP: 98520", "Issued by: Utopia", "Hgt: 173", "Eyes: green"));
  expect(compare("123").map(field => field.status)).toEqual(Array(fields.length).fill("match"));
  expect(compare("128")[0]).toMatchObject({ status: "different", value: "123 Main", observed: "128 Main" });
});

it("uses a custom field's literal or spaced key and vocabulary without rewriting the signed value", () => {
  const fields = mdocPaperFields([
    { namespace: "org.example", identifier: "permitIDCode", value: "A-123" },
    { namespace: "org.example", identifier: "familyName", value: "Doe" },
  ]);
  for (const label of ["familyName", "FAMILYNAME", "Family Name", "family_name", "FAMILY-NAME", "Last Name", "Surname"]) {
    expect(matchLabelledFields(fields, reading("Permit ID Code: A-123", label + ": Doe"))).toMatchObject([
      { status: "match", observed: "A-123" }, { status: "match", observed: "Doe" },
    ]);
  }
  expect(matchLabelledFields(fields, reading("permitIDCode:A123", "Surname: DOE", "Witness: Doe"))).toMatchObject([
    { status: "different", observed: "A123" }, { status: "different", observed: "DOE" },
  ]);
});

it("requires review for competing vocabulary, uncertain labels and a value without its label", () => {
  const fields = mdocPaperFields(["familyName", "surname"].map(identifier =>
    ({ namespace: "org.example", identifier, value: "Doe" })));
  expect(matchLabelledFields(fields, reading("Surname: Doe")).map(f => f.status)).toEqual(["uncertain", "uncertain"]);
  const page = reading("Family Name: Doe");
  page.words[0].confidence = 35;
  const single = fields.slice(0, 1);
  expect(matchLabelledFields(single, page)[0].status).toBe("uncertain");
  expect(matchLabelledFields(single, reading("Witness: Doe"))[0].status).toBe("uncertain");
  expect(matchLabelledFields(single, reading("Surname: Poe", "Family Name: Doe"))[0]).toMatchObject({
    status: "uncertain", observed: "Poe", alternatives: ["Doe"],
  });
});

it("retains literal codes for signed license fields", () => {
  expect(matchLabelledFields(license.fields, reading("DBB: 10052022"))).toMatchObject([
    { id: "DBB", status: "different", observed: "10052022" },
  ]);
});

it("scopes numbered labels to the selected document type and namespace", () => {
  const paper = reading("1 LN: Doe", "3 DOB: 10052022");
  const known = mdocPaperFields([surname], "org.iso.18013.5.1.mDL");
  expect(matchLabelledFields(known, paper)[0].status).toBe("match");
  expect(matchLabelledFields(license.fields, paper)[0]).toMatchObject({ status: "different", observed: "10052022" });
  for (const [type, ns] of [["org.example.record", namespace], ["org.iso.18013.5.1.mDL", "org.example"]]) {
    const other = mdocPaperFields([{ ...surname, namespace: ns }], type);
    expect(matchLabelledFields(other, paper)[0].status).toBe("uncertain");
    expect(matchLabelledFields(other, reading("Family Name: Doe"))[0].status).toBe("match");
  }
});

it("weighs the full label and still checks each word in the value", () => {
  const fields = mdocPaperFields([{ ...surname, value: "Van Doe" }]);
  const paper = reading("Family Name : Van Doe");
  paper.words[1].confidence = 82;
  expect(matchLabelledFields(fields, paper)[0].status).toBe("match");
  paper.words.at(-1).confidence = 82;
  expect(matchLabelledFields(fields, paper)[0].status).toBe("uncertain");
});

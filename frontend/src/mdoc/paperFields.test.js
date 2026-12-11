import { expect, it } from "vitest";
import { matchMdocFields, mdocPaperFields } from "./paperFields.js";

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
  const match = (...lines) => matchMdocFields(fields, reading(...lines))[0];
  expect(match("Surname: Poe", "Witness: Doe")).toMatchObject({ observed: "Poe", status: "different" });
  expect(match("Witness: Doe")).toMatchObject({ observed: "Doe", status: "uncertain" });
  expect(match("Surname: Doe", "Surname: Poe").status).toBe("uncertain");
  expect(match("Document number: 42").status).toBe("missing");
});

it("preserves namespace identity and requires review for a shared label", () => {
  const fields = mdocPaperFields([surname, { ...surname, namespace: "org.example" }]);
  expect(new Set(fields.map(field => field.id)).size).toBe(2);
  const matched = matchMdocFields(fields, reading("Family name: Doe"));
  expect(matched.map(field => field.status)).toEqual(["uncertain", "uncertain"]);
});

it("compares a custom field by its printed label and cannot compare binary display summaries", () => {
  const fields = mdocPaperFields([{ namespace: "org.example", identifier: "record_number", value: "A123" },
    { namespace, identifier: "portrait", value: "Binary data (34 bytes)", comparable: false }]);
  expect(fields).toHaveLength(1);
  expect(matchMdocFields(fields, reading("Record number:A123"))[0]).toMatchObject({ status: "match", observed: "A123" });
});

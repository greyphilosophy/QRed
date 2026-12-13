// Independent fixture issuer for a temporary browser test site. No private key leaves this process.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";

const frontend = resolve(import.meta.dirname, "../frontend");
const require = createRequire(resolve(frontend, "package.json"));
const { build } = await import(pathToFileURL(require.resolve("vite")));
const QRCode = require("qrcode");
const directory = resolve(process.argv[2]);
if (directory === frontend || directory.startsWith(frontend + "/")) throw Error("Expected an isolated test directory");
const outDir = resolve(directory, "site");
await mkdir(outDir);

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const { crv, kty, x, y } = publicKey.export({ format: "jwk" });
const kid = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
const issuer = { iss: "https://issuer.example/clinic", name: "Fictional Clinic", website: "https://issuer.example" };
const keys = [{ crv, kty, x, y, kid, use: "sig", alg: "ES256" }];
const time = "2026-08-18T10:10:00Z";
const directoryData = { time, issuerInfo: [{ issuer, keys, lastRetrieved: time }] };

function message(birthDate) {
  const entry = [
    { fullUrl: "resource:0", resource: { resourceType: "Patient",
      name: [{ family: "Fictionalpatient", given: ["June"] }], birthDate } },
    { fullUrl: "resource:1", resource: { resourceType: "Immunization", status: "completed",
      vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "207" }] },
      patient: { reference: "resource:0" }, occurrenceDateTime: "2021-03-10" } },
  ];
  const header = Buffer.from(JSON.stringify({ alg: "ES256", zip: "DEF", kid })).toString("base64url");
  const vc = { type: ["https://smarthealth.cards#health-card", "https://smarthealth.cards#immunization"],
    credentialSubject: { fhirVersion: "4.0.1", fhirBundle: { resourceType: "Bundle", type: "collection", entry } } };
  const payload = deflateRawSync(JSON.stringify({ iss: issuer.iss, nbf: 1615500000, vc })).toString("base64url");
  return header + "." + payload;
}

async function image(name, data, prefix = "") {
  const digits = [...data].map(c => String(c.charCodeAt(0) - 45).padStart(2, "0")).join("");
  const segments = [{ data: "shc:/" + prefix, mode: "byte" }, { data: digits, mode: "numeric" }];
  await QRCode.toFile(resolve(directory, name), segments, { scale: 6, errorCorrectionLevel: "L" });
}

const input = message("1991-03-04");
const signature = sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
const valid = input + "." + signature;
const changed = message("1992-03-04") + "." + signature;
const mid = Math.ceil(valid.length / 2);
await image("valid.png", valid);
await image("changed.png", changed);
await image("first.png", valid.slice(0, mid), "1/2/");
await image("second.png", valid.slice(mid), "2/2/");
await writeFile(resolve(directory, "example.smart-health-card"), JSON.stringify({ verifiableCredential: [valid] }));

await build({
  root: frontend, logLevel: "error", build: { outDir, emptyOutDir: false },
  plugins: [{
    name: "fictional-health-directory",
    load(id) {
      if (id === resolve(frontend, "src/registry/vci/vci_snapshot.json")) return JSON.stringify(directoryData);
    },
  }],
});

// Build a standalone test deployment with a disposable public pin. Only the
// exported, signed snapshot reaches the static server. No private key file.
import { generateKeyPairSync } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const frontend = resolve(import.meta.dirname, "../frontend");
const require = createRequire(resolve(frontend, "package.json"));
const { build } = await import(pathToFileURL(require.resolve("vite")));
const { CompactSign } = await import(pathToFileURL(require.resolve("jose")));
const outDir = resolve(process.argv[2]);
if (outDir.startsWith(frontend + "/")) throw Error("Expected an isolated test directory");
await mkdir(outDir);

const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
const authority = "utopia-board", kid = "disposable";
const pin = { authority, minimumVersion: 1, anchors: [{ kid, jwk: publicKey.export({ format: "jwk" }) }] };
const publicKeyMultibase = "zDnaecXrk39P2eHA5XS373bZ4uDdKmahSmfckK2UnCx7dsYZR";
const validity = { state: "active", effectiveAt: "2023-01-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" };
const schema = Number(process.argv[3] ?? 1);
const snapshot = {
  schema, authority, version: 1, issuedAt: "2026-12-01T00:00:00Z",
  ...(schema === 1 && { refreshAfter: "2026-12-04T00:00:00Z", expiresAt: "2026-12-08T00:00:00Z" }),
  issuers: [{
    id: "https://hospital.example/issuer", organization: "Utopia Hospital", domain: "hospital.example",
    jurisdiction: "Utopia", credentialTypes: ["BirthCertificateCredential"], ...validity,
    keys: [{ id: "did:key:" + publicKeyMultibase, publicKeyMultibase,
      effectiveAt: validity.effectiveAt, expiresAt: validity.expiresAt, ...(schema < 3 && { state: "active" }) }],
  }],
};
const signed = await new CompactSign(Buffer.from(JSON.stringify(snapshot)))
  .setProtectedHeader({ alg: "ML-DSA-65", typ: "qred-issuer-registry+jws", kid }).sign(privateKey);

await build({
  root: frontend, logLevel: "error", build: { outDir, emptyOutDir: false },
  plugins: [{
    name: "fictional-registry-authority",
    transform(_, id) {
      if (id === resolve(frontend, "src/registry/config.js")) {
        return "export const registryConfig = " + JSON.stringify(pin) + ";";
      }
    },
  }],
});
await mkdir(resolve(outDir, "registry"), { recursive: true });
await writeFile(resolve(outDir, "registry/issuers.jws"), signed);

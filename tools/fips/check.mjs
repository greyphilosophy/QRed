// Exercise both sides of the QRed wire format. Only disposable keys and fictional pages.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocumentBundle } from "../../frontend/src/documentBundle.js";
import { encodePageEvidence } from "../../frontend/src/pageEvidence.js";
import { registryConfig } from "../../frontend/src/registry/config.js";
import { authenticateRegistry } from "../../frontend/src/registry/protocol.js";
import { CHUNK_HEADER_BYTES, bytesToHex, encodeBase64Url, qrPayloadBytes, sealString, sha256, utf8 } from "../../frontend/src/sealFormat.js";
import { generateSigningKeyPair } from "../../frontend/src/signingKeys.js";
import { withProvider } from "./session.mjs";
import { verifyRecords } from "./records.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const frontend = resolve(here, "../../frontend");
const root = process.env.QRED_FIPS_DIR;
assert.ok(root && isAbsolute(root), "Set QRED_FIPS_DIR to the absolute provider directory");
const temp = mkdtempSync(join(tmpdir(), "qred-fips-"));
const require = createRequire(join(frontend, "package.json"));
const timestamp = "2026-01-01T00:00:00.000Z";
const content = "Example delivery year 2027";
const digest = async data => bytesToHex(await sha256(data));

function application() {
  const outfile = join(temp, "application.cjs");
  require("esbuild").buildSync({
    stdin: {
      contents: 'export * from "./qredSealer.js"; export * from "./qredVerifier.js"; ' +
        'export * from "./pdf/finalPdfReceipt.js"; export { PDFDocument } from "pdf-lib";',
      resolveDir: join(frontend, "src"),
    },
    platform: "node", bundle: true, format: "cjs", outfile,
  });
  return require(outfile);
}

function runCli(dir, key, seals) {
  const path = join(temp, "issuer-public-key.txt");
  writeFileSync(path, key);
  return spawnSync(process.execPath, [join(here, "verify.mjs"), path], {
    env: { QRED_FIPS_DIR: dir }, input: seals.join("\n"), encoding: "utf8", timeout: 15000,
  });
}

function refused(result) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "No verification result. Check the provider, public key and complete local seal set.\n");
}

async function exercise(app, version) {
  let retired;
  const { seals, publicKey, algorithm } = await withProvider(version, async service => {
    const { algorithm } = service;
    assert.equal((await service.sha256(utf8.encode("abc"))).toString("hex"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const key = await service.generate();
    const publicKey = (version === "3" ? "" : "QRed-" + algorithm + "-public:") + encodeBase64Url(key);
    retired = service.sign;
    const signer = { version, publicKey, sign: service.sign };
    const message = utf8.encode(content);
    const sig = await signer.sign(message);
    assert.ok(await service.verify(key, sig, message));
    message[message.length - 1] = 50;
    assert.equal(await service.verify(key, sig, message), false);
    sig[0] ^= 1;
    assert.equal(await service.verify(key, sig, utf8.encode(content)), false);

    // The ordinary QRed application must accept the provider signature on the exact page and receipt.
    const pageEvidence = encodePageEvidence({ text: content, width: 612, height: 792 });
    const record = await app.createSignedRecord({ content, pageEvidence, timestamp,
      pageContext: { pageNumber: 1, pageCount: 1 }, encodingStrategy: "zlib" }, signer);
    const page = await app.verifyQRedSeals(record.seals, publicKey);
    assert.equal(page.status, "VALID");
    assert.equal(page.content, content);
    const pdf = await app.PDFDocument.create();
    pdf.addPage().drawText(content);
    const receipt = await app.attachFinalPdfReceipt(await pdf.save(), { signer, publicKey, verifiedPages: [page] });
    const bytes = new Uint8Array(await receipt.arrayBuffer());
    const check = () => app.verifyFinalPdfReceipt(app.inspectFinalPdfReceipt(bytes), { publicKey, verifiedPages: [page] });
    assert.equal((await check()).status, "matched");
    bytes[12] ^= 1;
    assert.notEqual((await check()).status, "matched");
    return { seals: record.seals, publicKey, algorithm };
  });
  await assert.rejects(retired(utf8.encode(content)));
  assert.deepEqual(await verifyRecords(seals.toReversed(), publicKey), {
    status: "signature-verified", algorithm, records: 1, partialDocument: false,
    issuerChecked: false, visibleContentChecked: false,
  });
  const cli = runCli(root, publicKey, seals);
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).algorithm, algorithm);
  assert.equal(cli.stderr, "");

  // The trusted key is supplied separately. A lookup hint never supplies the verification key.
  const pair = await generateSigningKeyPair(algorithm);
  await assert.rejects(verifyRecords(seals, pair.publicKey));
  const options = { ...pair, timestamp, content, encodingStrategy: "plaintext" };
  const record = await app.createQRedSeals(options);
  assert.equal((await verifyRecords(record.seals, pair.publicKey)).algorithm, algorithm);
  const changed = record.seals.slice();
  const last = qrPayloadBytes(changed.at(-1));
  last[last.length - 1] = 50;
  changed[changed.length - 1] = sealString(last);
  await assert.rejects(verifyRecords(changed, pair.publicKey));
  // Reframing with a fresh transport digest must not rescue an invalid signature.
  const long = await app.createQRedSeals({ ...options, content: content.repeat(300) });
  assert.ok(long.seals.length > 1);
  assert.equal((await verifyRecords(long.seals.toReversed(), pair.publicKey)).algorithm, algorithm);
  await assert.rejects(verifyRecords(long.seals.slice(1), pair.publicKey));
  await assert.rejects(verifyRecords([long.seals[1], ...long.seals.slice(1)], pair.publicKey));
  const parts = long.seals.map(qrPayloadBytes);
  parts.at(-1)[parts.at(-1).length - 1] = 50;
  const replacement = await sha256(Buffer.concat(parts.map(p => p.slice(CHUNK_HEADER_BYTES))));
  parts.forEach(p => p.set(replacement, 4));
  await assert.rejects(verifyRecords(parts.map(p => sealString(p)), pair.publicKey));

  const texts = ["First page", "Second page", "Last page"];
  const [a, b, c] = await Promise.all(texts.map(text => digest(utf8.encode(text))));
  const node = (l, r) => digest(utf8.encode(l + r));
  const merkle = await node(await node(a, b), await node(c, c));
  const pages = async documentRoot => Promise.all(texts.map((text, i) =>
    app.createQRedSeals({ ...options, content: text, encodingStrategy: "gzip",
      pageContext: { pageNumber: i + 1, pageCount: 3, documentRoot } })));
  const ordered = await pages(merkle);
  assert.equal((await verifyRecords(ordered[0].seals, pair.publicKey)).partialDocument, true);
  const packet = await createDocumentBundle(ordered.toReversed());
  assert.equal((await verifyRecords(packet.seals, pair.publicKey)).records, 3);
  const inconsistent = await createDocumentBundle(await pages("0".repeat(64)));
  await assert.rejects(verifyRecords(inconsistent.seals, pair.publicKey));
  return { seals, publicKey };
}

async function registry() {
  const token = readFileSync(join(frontend, "public/registry/issuers.jws"), "utf8").trim();
  const [header, body, signature] = token.split(".");
  await authenticateRegistry(token, registryConfig);
  const input = utf8.encode(header + "." + body);
  const publicKey = Buffer.from(registryConfig.anchors[0].jwk.pub, "base64url");
  const sig = Buffer.from(signature, "base64url");
  await withProvider("6", async service => {
    assert.ok(await service.verify(publicKey, sig, input));
    input[input.length - 1] ^= 1;
    assert.equal(await service.verify(publicKey, sig, input), false);
  });
}

async function failureControls({ publicKey, seals }) {
  await assert.rejects(withProvider("4", () => true));
  await assert.rejects(withProvider("3", service => service.sign(utf8.encode(content))));
  await assert.rejects(withProvider("6", async service => { await service.generate(); await service.generate(); }));
  refused(runCli(root, publicKey, ["#QRED4:UVJTNA"]));
  refused(runCli(root, publicKey, ["#QRED3:confidential"]));
  refused(runCli(root, publicKey, Array(4097).fill(seals[0])));
  // A correctly signed record must never pass by silently falling back to the browser backend.
  const dir = join(temp, "missing");
  refused(runCli(dir, publicKey, seals));
  refused(runCli(temp, publicKey, seals));
  const conf = readFileSync(join(root, "fipsmodule.cnf"), "utf8");
  const config = join(temp, "fipsmodule.cnf");
  writeFileSync(config, conf);
  refused(runCli(temp, publicKey, seals));
  copyFileSync(join(root, "fips.so"), join(temp, "fips.so"));
  assert.equal(runCli(temp, publicKey, seals).status, 0);
  for (const setting of ["security-checks", "conditional-errors", "drbg-no-trunc-md", "tls1-prf-ems-check", "signature-digest-check"]) {
    const changed = conf.replace(setting + " = 1", setting + " = 0");
    assert.notEqual(changed, conf);
    writeFileSync(config, changed);
    refused(runCli(temp, publicKey, seals));
  }
  writeFileSync(config, conf.replace(/module-mac = [0-9A-F:]+/i, "module-mac = " + Array(32).fill("00").join(":")));
  refused(runCli(temp, publicKey, seals));
}

function indicatorControls() {
  // Suppress every new result on a failed self-test, missing indicator or explicit denial.
  // Byte counts include the ready marker and only earlier successful operations.
  const command = (op, text = "") => Buffer.concat([Buffer.of(op.charCodeAt(0), 0, 0, 0, text.length), Buffer.from(text)]);
  const input = Buffer.concat([command("D", "abc"), command("G"), command("S", "abc"), command("Q")]);
  function run(env) {
    return spawnSync(join(here, "build/faults"), [join(here, "provider.cnf"), "3"],
      { cwd: root, env, input, timeout: 15000 });
  }
  const control = run({});
  assert.equal(control.status, 0);
  assert.equal(control.stdout.length, 1 + 32 + 32 + 64);
  for (const [name, count] of Object.entries({ "self-test": 0, digest: 1, keygen: 33, sign: 65, verify: 65 })) {
    for (const mode of [{}, { DENY: "1" }]) {
      const failure = run({ FAULT_TARGET: name, ...mode });
      assert.equal(failure.status, 1, name);
      assert.equal(failure.stdout.length, count, name);
    }
  }
}

function evidence() {
  const repo = resolve(here, "../..");
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const artifacts = {
    provider: join(root, "fips.so"), installation: join(root, "fipsmodule.cnf"),
    helper: join(here, "build/provider"), configuration: join(here, "provider.cnf"),
    controls: join(here, "build/faults"), dependencies: join(frontend, "package-lock.json"),
  };
  const sha256 = Object.fromEntries(Object.entries(artifacts).map(([name, file]) =>
    [name, createHash("sha256").update(readFileSync(file)).digest("hex")]));
  const report = {
    scope: "QRed offline record verification and disposable signing interoperability",
    result: "engineering-checks-passed", deploymentApproval: "unassessed", qredValidated: false,
    referenceCertificate: 5586, providerVersion: "3.5.9", timestamp: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"),
    runtime: { node: process.version, os: process.platform, architecture: process.arch },
    algorithms: ["SHA-256", "Ed25519", "ML-DSA-65", "ML-DSA-44"],
    sha256,
  };
  console.log(JSON.stringify(report, null, 2));
}

try {
  const app = application();
  let sample;
  for (const version of ["3", "6", "7"]) {
    const tested = await exercise(app, version);
    sample ??= tested;
    console.error("PASS QRed v" + version + " key generation, signing, verification, transport, bundle and PDF interop");
  }
  await registry();
  console.error("PASS repository ML-DSA-65 registry signature and changed input");
  indicatorControls();
  console.error("PASS failed self-test, missing and denied service indicators");
  await failureControls(sample);
  console.error("PASS unavailable provider, invalid integrity, disabled checks and invalid requests");
  evidence();
} finally {
  rmSync(temp, { recursive: true, force: true });
}

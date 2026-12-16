import { PDFDocument } from "pdf-lib";
import { authenticateRegistry } from "../../src/registry/protocol.js";
import { registryConfig } from "../../src/registry/archive.js";
import { createQRedSeals, createSignedRecord } from "../../src/qredSealer.js";
import { sealSignatureMessage } from "../../src/sealSignature.js";
import { verifySealCollection } from "../../src/sealCollection.js";
import { attachFinalPdfReceipt, inspectFinalPdfReceipt, verifyFinalPdfReceipt } from "../../src/pdf/finalPdfReceipt.js";
import { deriveSigningPublicKey, generateSigningKeyPair } from "../../src/signingKeys.js";
import { bytesEqual, concatenate, decodeBase64Url, encodeBase64Url, utf8 } from "../../src/byteCodec.js";
import { command, frame, mlDsaAlgorithms, mlDsaLengths, sha256, withSession } from "./provider.js";

function check(value, stage) {
  if (!value) throw new Error("Failed check: " + stage);
}

async function rejects(action, message) {
  try { await action(); }
  catch (error) { if (message.test(error.message)) return; }
  throw new Error("Expected rejection");
}

async function setup(vm, guest, expected) {
  const copy = await vm.exec("sh", ["-c", "mkdir /tmp/lab && cd /tmp/lab && tar -xf - && sha256sum fips.so"], { input: guest });
  check(copy.exitCode === 0 && copy.stdout.split(" ")[0] === expected, "provider digest");
  const steps = ["-verify -in fipsmodule.cnf"];
  if (import.meta.env.QRED_X64) {
    const version = await vm.exec("sh", ["-c", command + "diagnostic version -v"]);
    check(version.exitCode === 0 && version.stdout.startsWith("OpenSSL 3.5.9 ") && !version.stderr, "installed version");
  } else steps.unshift("-out fipsmodule.cnf");
  for (const options of steps) {
    const result = await vm.exec("sh", ["-c", command + 'diagnostic fipsinstall -pedantic -module "$PWD/fips.so" ' + options]);
    check(result.exitCode === 0 && result.stderr.includes("PASSED") && !/^(entropy|nonce|os) /m.test(result.stderr), "install");
  }
}

// Run a fresh process per control. An already seeded DRBG can mask a disconnected source.
async function controls(vm, name, seed, publicKey) {
  const profile = mlDsaLengths(name);
  const message = utf8.encode("QRed random-source control");
  const results = [];
  for (const op of ["generate", "randomized"]) {
    for (const allow of [false, true]) {
      const mode = allow ? "control-source" : "control-deny";
      const request = op === "generate" ? frame("G") : frame("I", seed);
      const input = concatenate(op === "generate" ? [request, frame("Q")] : [request, frame("S", message), frame("Q")]);
      request.fill(0);
      try {
        const result = await vm.exec("sh", ["-c", command + "probe " + mode + " " + profile.version], { input, encoding: "buffer" });
        const events = new TextDecoder().decode(result.stderr).trim();
        const prefix = op === "generate" ? 1 : 1 + profile.publicKey;
        check(result.stdout[0] === 82, "startup");
        if (allow) {
          check(result.exitCode === 0 && events === "entropy 384 test\nos 48 0", "source control");
          check(result.stdout.length === prefix + (op === "generate" ? profile.publicKey : profile.signature), "control length");
          if (op === "randomized") {
            check(await crypto.subtle.verify(name, publicKey, result.stdout.subarray(prefix), message), "independent verifier");
          }
        } else {
          check(result.exitCode === 1 && events === "entropy 384 denied" && result.stdout.length === prefix, "denied source");
        }
        results.push({ op, source: allow ? "test" : "denied", exit: result.exitCode });
      } finally { input.fill(0); }
    }
  }
  return results;
}

async function workflow(vm, name, registry) {
  const pair = await crypto.subtle.generateKey(name, true, ["sign", "verify"]);
  const seed = new Uint8Array(await crypto.subtle.exportKey("raw-seed", pair.privateKey));
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw-public", pair.publicKey));
  const publicKey = "QRed-" + name + "-public:" + encodeBase64Url(pub);
  const content = "Fictional record 2017";
  const metadata = { pageContext: { pageNumber: 1, pageCount: 1 }, timestamp: "2026-01-01T00:00:00.000Z" };
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 300]).drawText(content, { x: 10, y: 200 });
  const base = await pdf.save();
  let sealed, record, signed, control;
  try {
    control = await controls(vm, name, seed, pair.publicKey);
    const privateKey = "QRed-" + name + "-private:" + encodeBase64Url(seed);
    signed = await withSession(vm, name, "imported", async () => {
      await rejects(() => generateSigningKeyPair(name), /Local cryptography unavailable/);
      await rejects(() => generateSigningKeyPair(name, new Uint8Array(32)), /Local cryptography unavailable/);
      check(await deriveSigningPublicKey(privateKey) === publicKey, "derived public key");
      record = await createQRedSeals({ content, ...metadata, privateKey, publicKey });
      const payload = JSON.parse(record.payload_json);
      check(await crypto.subtle.verify(name, pair.publicKey, decodeBase64Url(payload.signature),
        sealSignatureMessage(payload, content)), "independent page verification");
      const repeated = await createQRedSeals({ content, ...metadata, privateKey, publicKey });
      check(record.payload_json === repeated.payload_json, "explicit deterministic signing");
      const verifiedPages = await verifySealCollection(record.seals, publicKey);
      const result = await attachFinalPdfReceipt(base, { privateKey, publicKey, verifiedPages });
      sealed = new Uint8Array(await result.arrayBuffer());
    });
  } finally { seed.fill(0); }

  // Only public inputs reach this new verifier process. Recompute framing on
  // the changed page, so the signature itself must reject the altered year.
  const verified = await withSession(vm, name, "verify", async () => {
    await rejects(() => generateSigningKeyPair(name), /Local cryptography unavailable/);
    await rejects(() => generateSigningKeyPair(name, new Uint8Array(32)), /Local cryptography unavailable/);
    await rejects(() => deriveSigningPublicKey("QRed-" + name + "-private:" + encodeBase64Url(new Uint8Array(32))),
      /Local cryptography unavailable/);
    check(bytesEqual(await sha256(base), new Uint8Array(await crypto.subtle.digest("SHA-256", base))), "SHA-256");
    const pages = await verifySealCollection(record.seals, publicKey);
    check(pages.length === 1 && pages[0].status === "VALID" && pages[0].signature_valid, "valid page");
    const altered = await createSignedRecord({ ...metadata, content: content.replace("2017", "2012") },
      { version: record.version, publicKey, sign: () => decodeBase64Url(JSON.parse(record.payload_json).signature) });
    const [bad] = await verifySealCollection(altered.seals, publicKey);
    check(bad.status === "INVALID" && !bad.signature_valid, "altered year");
    const verify = bytes => verifyFinalPdfReceipt(inspectFinalPdfReceipt(bytes), { publicKey, verifiedPages: pages });
    check((await verify(sealed)).status === "matched", "exact PDF");
    const changed = sealed.slice();
    changed[7] = changed[7] === 55 ? 54 : 55;
    check((await verify(changed)).status === "invalid", "altered PDF");
    if (name === "ML-DSA-65") {
      check((await authenticateRegistry(registry, registryConfig)).authority === "qred", "issuer list");
      const index = registry.lastIndexOf(".") + 1;
      const broken = registry.slice(0, index) + (registry[index] === "A" ? "B" : "A") + registry.slice(index + 1);
      await rejects(() => authenticateRegistry(broken, registryConfig), /ML-DSA-65 signature/);
    }
  });
  check(signed.sign === 3 && signed.digest > 0 && verified.verify >= 4 && verified.digest > 0 &&
    !verified.sign && !verified.derive, "service coverage");
  return { name, control, signed, verified, alteredYearRejected: true, alteredPdfRejected: true };
}

export async function run(createKernel, kernel, guest, registry, provider) {
  check(!navigator.onLine, "offline");
  const vm = await createKernel({ kernel, aslr: true, memoryMiB: import.meta.env.QRED_X64 ? 512 : 160 });
  try {
    const os = await vm.exec("uname", ["-srm"]);
    check(os.exitCode === 0, "guest startup");
    await setup(vm, guest, provider);
    const rows = [];
    for (const name of mlDsaAlgorithms) rows.push(await workflow(vm, name, registry));
    return { guest: os.stdout.trim(), rows, registrySignatureChecked: true };
  } finally { vm.stop(); }
}

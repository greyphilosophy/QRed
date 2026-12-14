import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesEqual, bytesToHex, decodeBase64Url, encodeBase64Url, hexToBytes, sha256, utf8 } from "../../src/byteCodec.js";
import { createQRedSeals, createSignedRecord } from "../../src/qredSealer.js";
import { verifyQRedSeals } from "../../src/qredVerifier.js";
import { sealSignatureMessage } from "../../src/sealSignature.js";
import { decodeSigningKey, deriveSigningPublicKey, generateSigningKeyPair, verifySignature } from "../../src/signingKeys.js";
import { authenticateRegistry } from "../../src/registry/protocol.js";
import { registryConfig } from "../../src/registry/config.js";

class CheckFailure extends Error {}

const schemes = { "ML-DSA-44": ml_dsa44, "ML-DSA-65": ml_dsa65 };
const bytes = hex => hex === "" ? new Uint8Array() : hexToBytes(hex.toLowerCase(), hex.length / 2);
const empty = new Uint8Array();

function check(condition, label) {
  if (!condition) throw new CheckFailure(label);
}

async function runVectors(groups, go) {
  const results = [];
  for (const [name, scheme] of Object.entries(schemes)) {
    const qredVerify = (signature, message, pub) => verifySignature(signature, message,
      `QRed-${name}-public:${encodeBase64Url(pub)}`, name === "ML-DSA-44" ? "7" : "6");
    const counts = { keys: 0, deterministic: 0, randomized: 0, valid: 0, invalid: 0 };
    for (const group of groups.filter(g => g.parameterSet === name)) {
      for (const test of group.tests) {
        const id = `${name} ${group.mode} tg${group.tgId} tc${test.tcId}`;
        const expected = test.expected;
        if (group.mode === "keyGen") {
          const seed = bytes(test.seed);
          const pair = scheme.keygen(seed);
          check(bytesEqual(pair.publicKey, bytes(expected.pk)), id + " public");
          check(bytesEqual(pair.secretKey, bytes(expected.sk)), id + " expanded secret");
          check(bytesEqual(go.publicKey(name, seed), pair.publicKey), id + " Go public");
          const label = `QRed-${name}-`;
          const derived = await deriveSigningPublicKey(label + "private:" + encodeBase64Url(seed));
          check(derived === label + "public:" + encodeBase64Url(pair.publicKey), id + " QRed public");
          counts.keys++;
          continue;
        }
        const message = bytes(test.message), context = bytes(test.context);
        if (group.mode === "sigGen") {
          // Inject ACVP randomness only at the dependency boundary. Production signing always uses fresh randomness.
          const extraEntropy = group.deterministic ? false : bytes(test.rnd);
          const secret = bytes(test.sk);
          const signature = scheme.sign(message, secret, { context, extraEntropy });
          check(bytesEqual(signature, bytes(expected.signature)), id + " signature");
          const pub = scheme.getPublicKey(secret);
          check(go.verify(name, pub, message, signature, context) === true, id + " Go verify");
          if (!context.length) check(await qredVerify(signature, message, pub) === true, id + " QRed verify");
          counts[group.deterministic ? "deterministic" : "randomized"]++;
        } else {
          const pub = bytes(test.pk), sig = bytes(test.signature);
          check(scheme.verify(sig, message, pub, { context }) === expected.testPassed, id + " verify");
          check(go.verify(name, pub, message, sig, context) === expected.testPassed, id + " Go verify");
          if (!context.length) check(await qredVerify(sig, message, pub) === expected.testPassed, id + " QRed verify");
          counts[expected.testPassed ? "valid" : "invalid"]++;
        }
      }
    }
    check(counts.keys === 25 && counts.deterministic === 15 && counts.randomized === 15 &&
      counts.valid === 3 && counts.invalid === 12, name + " vector coverage");
    results.push({ name, ...counts });
  }
  return results;
}

async function checkSeals(name, version, size, go) {
  const pair = await generateSigningKeyPair(name);
  const seed = decodeSigningKey(pair.privateKey, "private");
  const pub = decodeSigningKey(pair.publicKey, "public");
  const opts = { content: "Fictional record — year 2017", timestamp: "2026-01-01T00:00:00.000Z", encodingStrategy: "plaintext" };
  const other = await generateSigningKeyPair(name);
  try {
    check(bytesEqual(go.publicKey(name, seed), pub), name + " seed");
    const record = await createQRedSeals({ ...opts, ...pair });
    check(record.version === version && record.algorithm === name, name + " profile");
    check(record.key_id === bytesToHex(go.digest(pub)).slice(0, 16), name + " key ID");
    const message = sealSignatureMessage(record, opts.content);
    const changed = sealSignatureMessage(record, opts.content.replace("2017", "2012"));
    const signature = decodeBase64Url(JSON.parse(record.payload_json).signature);
    check(signature.length === size && go.verify(name, pub, message, signature, empty) === true, name + " QRed to Go");
    check(go.verify(name, pub, changed, signature, empty) === false, name + " changed year");
    const independent = go.sign(name, seed, message);
    check(independent.length === size && await verifySignature(independent, message, pair.publicKey, version) === true, name + " Go to QRed");

    // Reframe the same signature over altered text so even the multipart digest is correct.
    const signer = { publicKey: pair.publicKey, version, sign: () => independent };
    const imported = await createSignedRecord(opts, signer);
    const altered = await createSignedRecord({ ...opts, content: opts.content.replace("2017", "2012") }, signer);
    for (const valid of [record, imported]) {
      const verified = await verifyQRedSeals(valid.seals, pair.publicKey);
      check(verified.status === "VALID" && verified.signature_valid && verified.content === opts.content, name + " signed record");
    }
    const invalid = await verifyQRedSeals(altered.seals, pair.publicKey);
    check(invalid.status === "INVALID" && invalid.signature_valid === false && invalid.content.endsWith("2012"), name + " altered record");
    check((await verifyQRedSeals(imported.seals, other.publicKey)).status === "INVALID", name + " wrong key");
    check(await verifySignature(independent, message, other.publicKey, version) === false, name + " mismatched public key");
    check(go.verify(name, decodeSigningKey(other.publicKey, "public"), message, independent, empty) === false,
      name + " mismatched public key in Go");

    const corrupt = independent.slice();
    corrupt[0] ^= 1;
    const malformed = [independent.slice(1), new Uint8Array([...independent, 0]), corrupt, new Uint8Array(size)];
    if (name !== "Ed25519") {
      const repeated = await createQRedSeals({ ...opts, ...pair });
      check(JSON.parse(repeated.payload_json).signature !== JSON.parse(record.payload_json).signature,
        name + " randomized signing");
      // A hint count above omega cannot be a canonical ML-DSA signature.
      const hint = independent.slice();
      hint[hint.length - 1] = 255;
      malformed.push(hint);
      check(await verifySignature(independent, message, pair.publicKey, version === "6" ? "7" : "6") === false, name + " wrong version");
      check(go.verify(name, pub, message, signature, utf8.encode("other")) === false, name + " wrong context");
    }
    for (const bad of malformed) {
      check(await verifySignature(bad, message, pair.publicKey, version) === false, name + " malformed signature");
      check(go.verify(name, pub, message, bad, empty) === false, name + " malformed signature in Go");
    }
    return { name, version, bytes: size, fragments: record.seals.length, malformedRejected: malformed.length };
  } finally { seed.fill(0); }
}

async function checkRegistry(jws, go) {
  const [header, body, signature] = jws.split(".");
  const snapshot = await authenticateRegistry(jws, registryConfig);
  const { kid } = JSON.parse(new TextDecoder().decode(decodeBase64Url(header)));
  const pin = registryConfig.anchors.find(anchor => anchor.kid === kid);
  const verify = payload => go.verify("ML-DSA-65", decodeBase64Url(pin.jwk.pub),
    utf8.encode(header + "." + payload), decodeBase64Url(signature), empty);
  const altered = encodeBase64Url(utf8.encode(JSON.stringify({ ...snapshot, version: snapshot.version + 1 })));
  check(verify(body) === true && verify(altered) === false, "registry cross-check");
  const rejected = await authenticateRegistry([header, altered, signature].join("."), registryConfig)
    .then(() => false, error => error.message === "Invalid registry ML-DSA-65 signature");
  check(rejected, "registry altered version");
  return snapshot.version;
}

async function load({ wasm, wasmHash, target }) {
  const source = Uint8Array.from(atob(wasm), c => c.charCodeAt(0)).buffer;
  check(bytesToHex(await sha256(source)) === wasmHash, "Wasm integrity");
  const runtime = new globalThis.Go();
  if (target !== "mldsa") runtime.env.GODEBUG = "fips140=only";
  const { instance, module } = await WebAssembly.instantiate(source, runtime.importObject);
  const stopped = runtime.run(instance, module, source).catch(() => undefined);
  check(globalThis.reference && !runtime.exited, "Go startup");
  return { go: globalThis.reference, stopped };
}

async function run({ target, groups, registry }, go) {
  const { toolchain, enabled, enforced, version, profile } = go;
  const status = { toolchain, enabled, enforced, version, profile };
  const mlSeals = async () => [await checkSeals("ML-DSA-44", "7", 2420, go), await checkSeals("ML-DSA-65", "6", 3309, go)];
  if (target === "probe") {
    check(enabled && enforced && version === "v1.26.0" && profile === "v1.26.0-cd900eea", "ML-DSA module mode");
    return { status, seals: await mlSeals() };
  }
  if (target === "geomys") {
    check(enabled && enforced && version === "v1.0.1" && profile === version, "candidate mode");
    return { status, seal: await checkSeals("Ed25519", "3", 64, go) };
  }
  check(!enabled && !enforced && toolchain === "go1.27.5", "ML-DSA reference mode");
  return {
    status,
    vectors: await runVectors(groups, go),
    seals: await mlSeals(),
    registryVersion: await checkRegistry(registry, go),
  };
}

globalThis.onmessage = async ({ data }) => {
  try {
    const rejected = await load({ ...data, wasmHash: "0".repeat(64) })
      .then(() => false, error => error instanceof CheckFailure && error.message === "Wasm integrity");
    check(rejected, "wrong Wasm digest accepted");
    const { go, stopped } = await load(data);
    const report = await Promise.race([run(data, go), stopped.then(() => { throw new CheckFailure("Go stopped"); })]);
    globalThis.postMessage({ passed: true, wrongDigestRejected: true, ...report });
  } catch (error) {
    globalThis.postMessage({ passed: false, stage: error instanceof CheckFailure ? error.message : "unexpected browser failure" });
  }
};
globalThis.postMessage("ready");

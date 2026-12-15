import { serviceError, serviceQueue } from "../level1/services.js";
import { ML_DSA_44, ML_DSA_65 } from "../../src/signatureProfile.js";
import { concatenate } from "../../src/byteCodec.js";

export const localEvaluation = Object.freeze(["6", "7"]);
export const mlDsaRestriction = "";
export const mlDsaAlgorithms = Object.freeze([ML_DSA_44, ML_DSA_65]);
const profiles = new Map([
  [ML_DSA_44, { version: "7", seed: 32, publicKey: 1312, signature: 2420 }],
  [ML_DSA_65, { version: "6", seed: 32, publicKey: 1952, signature: 3309 }],
]);
export const mlDsaLengths = name => profiles.get(name);
const unavailable = () => { throw serviceError(); };
export { unavailable as keygenAsync, unavailable as generateMlDsaKeys, unavailable as requireMlDsaProvider,
  unavailable as getPublicKeyAsync,
  unavailable as signAsync, unavailable as verifyAsync };

let active;

export function frame(op, input = new Uint8Array()) {
  if (input.length > 8 * 1024 * 1024 + 65536 + 4096) throw serviceError();
  const packet = new Uint8Array(5 + input.length);
  packet[0] = op.charCodeAt(0);
  new DataView(packet.buffer).setUint32(1, input.length);
  packet.set(input, 5);
  return packet;
}

export async function withSession(vm, name, mode, run) {
  if (active || !profiles.has(name) || !["verify", "imported"].includes(mode)) throw serviceError();
  const profile = profiles.get(name);
  const child = await vm.spawn("sh", ["-c", command + "probe " + mode + " " + profile.version], { pty: false });
  const reader = child.stdout.getReader(), writer = child.stdin.getWriter();
  let observed = false;
  const trace = child.stderr.pipeTo(new WritableStream({ write() { observed = true; } }))
    .catch(() => { observed = true; });
  const counts = { digest: 0, derive: 0, sign: 0, verify: 0 };
  async function read(length) {
    const output = new Uint8Array(length);
    for (let offset = 0; offset < length;) {
      const { done, value } = await reader.read();
      if (done || !value.length || offset + value.length > length || observed) throw serviceError();
      output.set(value, offset);
      offset += value.length;
    }
    return output;
  }
  async function send(op, bytes, length) {
    const packet = frame(op, bytes);
    try {
      await writer.write(packet);
      return await read(length);
    } finally { packet.fill(0); }
  }
  const execute = serviceQueue(async ({ op, message, key, signature }) => {
    counts[op]++;
    if (op === "digest") return send("D", message, 32);
    if (op === "verify") {
      const [valid] = await send("V", concatenate([key, signature, message]), 1);
      if (valid > 1) throw serviceError();
      return valid === 1;
    }
    if (mode !== "imported" || !["derive", "sign"].includes(op)) throw serviceError();
    const publicKey = await send("I", key, profile.publicKey);
    const output = op === "derive" ? publicKey : await send("S", message, profile.signature);
    if ((await send("Z", undefined, 1))[0] !== 90) throw serviceError();
    return output;
  });
  try {
    if ((await read(1))[0] !== 82) throw serviceError();
    active = { name, mode, execute };
    await run();
    await writer.write(frame("Q"));
    await writer.close();
    if (!(await reader.read()).done) throw serviceError();
    await Promise.all([child.ended, trace]);
    if (child.exitCode !== 0 || observed) throw serviceError();
    return counts;
  } finally {
    active = undefined;
    if (child.exitCode == null) await writer.abort().catch(() => {});
  }
}

const loader = 'exec ./ld-linux-aarch64.so.1 --library-path . ./';
export const command = 'cd /tmp/lab && export OPENSSL_CONF=/dev/null OPENSSL_MODULES="$PWD" && ' +
  (import.meta.env.QRED_X64
    ? 'export PATH="$PWD:$PATH" BOX64_MAXCPU=1 BOX64_LOG=0 BOX64_NOBANNER=1 BOX64_DYNAREC=1 && ' + loader + 'box64 ./'
    : loader);

export async function sha256(input) {
  const message = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  if (!active) throw serviceError();
  return active.execute({ op: "digest", message });
}

export async function importMlDsaSigner(name, seed) {
  if (!active || active.mode !== "imported" || active.name !== name) throw serviceError();
  const session = active;
  const publicKey = await session.execute({ op: "derive", key: seed });
  const copy = seed.slice();
  return {
    publicKey,
    sign(message) {
      if (active !== session) throw serviceError();
      return session.execute({ op: "sign", key: copy, message });
    },
    dispose() { copy.fill(0); },
  };
}

export async function verifyMlDsa(name, signature, message, key) {
  if (!active || active.name !== name) throw serviceError();
  const profile = profiles.get(name);
  if (signature.length !== profile.signature || key.length !== profile.publicKey) return false;
  return active.execute({ op: "verify", signature, message, key });
}

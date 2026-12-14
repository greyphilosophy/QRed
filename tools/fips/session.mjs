import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { isLocalSealVersion, signatureAlgorithm, signatureBytes } from "../../frontend/src/signatureProfile.js";

const helper = fileURLToPath(new URL("./build/provider", import.meta.url));
const config = fileURLToPath(new URL("./provider.cnf", import.meta.url));
const publicSizes = { 3: 32, 6: 1952, 7: 1312 };
const unavailable = () => new Error("QRed local cryptographic service unavailable");

export async function withProvider(version, use) {
  const cwd = process.env.QRED_FIPS_DIR;
  if (!cwd || !isAbsolute(cwd) || !isLocalSealVersion(version)) throw unavailable();
  const child = spawn(helper, [config, version], {
    cwd, env: {}, stdio: ["pipe", "pipe", "ignore"], timeout: 60000,
  });
  const { stdin, stdout } = child;
  let active = true, busy = false;
  function stop() {
    active = false;
    child.kill();
  }
  const closed = once(child, "close").catch(() => [null]);
  stdin.on("error", stop);
  stdout.on("error", stop);
  child.on("error", stop);

  const chunks = stdout[Symbol.asyncIterator]();
  async function receive(size) {
    const result = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { value, done } = await chunks.next();
      if (!active || done || value.length > size - offset) throw unavailable();
      offset += value.copy(result, offset);
    }
    return result;
  }
  async function request(op, input, size) {
    if (!active || busy || !(input instanceof Uint8Array) || input.length > 8 * 1024 * 1024 + 65536 + 4096) {
      stop();
      throw unavailable();
    }
    busy = true;
    try {
      const header = Buffer.alloc(5);
      header[0] = op.charCodeAt(0);
      header.writeUInt32BE(input.length, 1);
      stdin.write(header);
      if (input.length) stdin.write(Buffer.from(input));
      return size ? await receive(size) : null;
    } catch {
      stop();
      throw unavailable();
    } finally {
      busy = false;
    }
  }

  const pub = publicSizes[version], sig = signatureBytes(version);
  const service = Object.freeze({
    version, algorithm: signatureAlgorithm(version),
    sha256: data => request("D", data, 32),
    generate: () => request("G", new Uint8Array(), pub),
    sign: msg => request("S", msg, sig),
    async verify(publicKey, signature, message) {
      if (publicKey.length !== pub || signature.length !== sig || !message.length) throw unavailable();
      const value = await request("V", Buffer.concat([publicKey, signature, message]), 1);
      if (value[0] > 1) throw unavailable();
      return value[0] === 1;
    },
  });
  try {
    if ((await receive(1)).toString() !== "R") throw unavailable();
    const result = await use(service);
    await request("Q", new Uint8Array(), 0);
    active = false;
    stdin.end();
    const [code] = await closed;
    if (code !== 0) throw unavailable();
    return result;
  } finally {
    if (active) {
      active = false;
      stdin.end();
      await closed;
    }
  }
}

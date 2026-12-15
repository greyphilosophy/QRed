import { bytesToHex, utf8 } from "../../../src/byteCodec.js";
import { decodeFixedBase64 } from "../../../src/attestation.js";
import { sha256, verifyAsync } from "../provider.js";
import { parseRequest } from "./policy.js";

export { parseRequest };

const hex = async bytes => bytesToHex(await sha256(bytes));
const bounded = (bytes, max) => bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= max;

export async function identifyRelease({ request, launcher, program }) {
  const { profile, commit, hash, wasm } = parseRequest(request);
  if (!bounded(launcher, 16 << 20) || !bounded(program, 16 << 20) ||
      await hex(program) !== hash) throw new Error("Release inputs differ");
  const publicKey = decodeFixedBase64(profile.releaseKey, 32);
  return { profile, commit, hash, wasm, publicKey, keyId: await hex(publicKey),
    approvalHash: await hex(request), launcherHash: await hex(launcher) };
}

export async function inspectRelease({ request, launcher, program, signature }) {
  const release = await identifyRelease({ request, launcher, program });
  if (!(signature instanceof Uint8Array) || signature.length !== 64 ||
      !await verifyAsync(signature, request, release.publicKey)) throw new Error("Unverified request");
  const { profile, keyId, approvalHash, launcherHash, hash } = release;
  const signatureHash = await hex(signature);
  const statement = utf8.encode("QRed distribution review v1\n" + JSON.stringify({
    scope: "evaluation-only", keyId, sequence: profile.sequence, expires: profile.expires,
    approvalHash, signatureHash, launcherHash, programHash: hash,
  }) + "\n");
  return { ...release, signatureHash, statement, statementHash: await hex(statement) };
}

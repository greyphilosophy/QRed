import { bytesToHex, sha256 } from "./byteCodec.js";

async function sha256Hex(value, digest = sha256) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return bytesToHex(await digest(bytes));
}

async function pageContentHash(body) { return sha256Hex(body); }

export async function documentMerkleRoot(pageTexts) {
  const leaves = await Promise.all(pageTexts.map((pageText) => pageContentHash(pageText)));
  return documentRootFromHashes(leaves);
}

export async function documentRootFromHashes(leaves, digest = sha256) {
  if (leaves.length === 0) return sha256Hex(new Uint8Array(), digest);
  let level = leaves;
  while (level.length > 1) {
    const nextLevel = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index];
      const right = level[index + 1] ?? left;
      nextLevel.push(await sha256Hex(`${left}${right}`, digest));
    }
    level = nextLevel;
  }
  return level[0];
}

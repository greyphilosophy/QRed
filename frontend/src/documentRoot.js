import { bytesToHex, sha256 } from "./byteCodec.js";

async function sha256Hex(value, digest = sha256) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return bytesToHex(await digest(bytes));
}

export async function documentMerkleRoot(pageTexts) {
  return documentRootFromHashes(await Promise.all(pageTexts.map(page => sha256Hex(page))));
}

async function tree(leaves, digest, visitLevel) {
  if (!leaves.length) return sha256Hex(new Uint8Array(), digest);
  let level = leaves;
  while (level.length > 1) {
    visitLevel?.(level);
    const next = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index];
      const right = level[index + 1] ?? left;
      next.push(await sha256Hex(left + right, digest));
    }
    level = next;
  }
  return level[0];
}

export function documentRootFromHashes(leaves, digest = sha256) {
  return tree(leaves, digest);
}

// Paths are ordered from the leaf up. An unpaired node is its own sibling.
export async function documentTreeWithProofs(leaves) {
  const levels = [];
  const root = await tree(leaves, sha256, level => levels.push(level));
  return { root, proof(index) {
    return levels.map(level => {
      const sibling = level[index ^ 1] ?? level[index];
      index >>= 1;
      return sibling;
    });
  } };
}

export async function matchesDocumentPath(hash, index, count, path, root, digest) {
  if (index < 0 || index >= count || path.length !== Math.ceil(Math.log2(count))) return false;
  for (const sibling of path) {
    if ((index ^ 1) >= count && sibling !== hash) return false;
    hash = await sha256Hex(index & 1 ? sibling + hash : hash + sibling, digest);
    index >>= 1;
    count = Math.ceil(count / 2);
  }
  return hash === root;
}

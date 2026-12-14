import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { strictUtf8, MAX_CHUNKS } from "../../frontend/src/sealFormat.js";
import { readSigningKeyFile } from "../../frontend/src/signingKeys.js";
import { verifyRecords } from "./records.mjs";

async function read(stream, limit) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error();
    parts.push(chunk);
  }
  return strictUtf8.decode(Buffer.concat(parts));
}

try {
  const file = process.argv[2];
  if (process.argv.length !== 3 || /private-key/i.test(basename(file))) throw new Error();
  const text = await read(createReadStream(file), 4096);
  const key = await readSigningKeyFile(new File([text], basename(file)), "public");
  const input = await read(process.stdin, 18 * 1024 * 1024);
  const seals = input.trimEnd().split(/\r?\n/, MAX_CHUNKS + 1);
  console.log(JSON.stringify(await verifyRecords(seals, key)));
} catch {
  console.error("No verification result. Check the provider, public key and complete local seal set.");
  process.exitCode = 1;
}

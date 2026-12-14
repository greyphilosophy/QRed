// Disposable browser fixtures for the test runner. Only public material leaves this page.
import { createDocumentBundle } from "../../../src/documentBundle.js";
import { bytesToHex, encodeBase64Url, encodeChunk, encodeEnvelope, sealSignatureMessage,
  sealString, sha256, utf8 } from "../../../src/sealFormat.js";

window.examples = (async () => {
  const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const sign = async bytes => new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, bytes));
  const hash = async bytes => bytesToHex(await sha256(bytes));
  const key_id = (await hash(pub)).slice(0, 16);
  const text = ["Fictional record 2027", "Page two", "Page three"].map(s => utf8.encode(s));
  async function signed(data, index, root) {
    const meta = { version: "3", timestamp: "2026-01-01T00:00:00.000Z", key_id,
      pdf: !!root, page_number: index + 1, page_count: root ? text.length : 1, document_root: root };
    const signature = await sign(sealSignatureMessage(meta, data));
    return encodeEnvelope(meta, signature, data, "plaintext");
  }
  const [a, b, c] = await Promise.all(text.map(hash));
  const root = await hash(utf8.encode(await hash(utf8.encode(a + b)) + await hash(utf8.encode(c + c))));
  const pages = root => Promise.all(text.map(async (body, i) => ({ seals: [sealString(await signed(body, i, root))] })));
  const complete = await pages(root);
  const bundle = async records => (await createDocumentBundle(records)).seals.join("\n");
  const record = await signed(text[0], 0);
  const changed = record.slice();
  changed[changed.length - 1] = "2".charCodeAt(0);
  const digest = await sha256(record);
  const fragment = (i, data) => sealString(encodeChunk(digest, i, 2, data));
  const parts = [fragment(1, record.slice(50)), fragment(0, record.slice(0, 50))];
  const wrong = [fragment(1, changed.slice(50)), parts[1]];
  return {
    "test-public.txt": encodeBase64Url(pub), "abc.txt": "abc", "signature.txt": encodeBase64Url(await sign(utf8.encode("abc"))),
    "year.txt": sealString(record), "changed-year.txt": sealString(changed), "multipart.txt": parts.join("\n"),
    "changed-part.txt": wrong.join("\n"), "page-two.txt": complete[1].seals[0],
    "bundle.txt": await bundle([complete[1], complete[2], complete[0]]),
    "wrong-root.txt": await bundle(await pages("0".repeat(64))),
  };
})();

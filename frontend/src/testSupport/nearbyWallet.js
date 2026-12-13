// Fictional ISO 18013-5 Annex D keys and issuer items. A separate Node crypto
// implementation acts as the wallet for both the browser and transport tests.
import { Buffer } from "node:buffer";
import { createPrivateKey, sign, createECDH, createHash, createHmac, hkdfSync, createDecipheriv, createCipheriv } from "node:crypto";
import { decode, encode, Tagged } from "cborg";
import { readFixture } from "./fixtureFiles.js";

const bytes = hex => Buffer.from(hex, "hex");
const cbor = data => decode(data, { useMaps: true, tags: Tagged.preserve(0, 24, 1004) });
const wrap = value => new Tagged(24, encode(value));
const namespace = "org.iso.18013.5.1";
const docType = namespace + ".mDL";
const service = bytes("45efef742b2c4837a9a3b0e1d05a6917");
const device = createECDH("prime256v1");
device.setPrivateKey(bytes("6ed542ad4783f0b18c833fadf2171273a35d969c581691ef704359cc7cf1e8c0"));
const ephemeral = createECDH("prime256v1");
ephemeral.setPrivateKey(bytes("c1917a1579949a042f1ba9fc53a2df9b1bc47adf31c10f813ed75702d1c1f136"));
const point = ephemeral.getPublicKey();
const key = new Map([[1, 2], [-1, 1], [-2, point.subarray(1, 33)], [-3, point.subarray(33)]]);
export const options = new Map([[0, true], [1, false], [10, service]]);
export const engagement = new Map([[0, "1.0"], [1, [1, wrap(key)]], [2, [[2, 1, options]]]]);
export const uri = "mdoc:" + Buffer.from(encode(engagement)).toString("base64url");

export function walletReply(message, { disclose, wrongMac, alter, signature } = {}) {
  const establishment = cbor(message);
  const reader = establishment.get("eReaderKey");
  const cose = cbor(reader.value);
  const peer = Buffer.concat([Buffer.of(4), cose.get(-2), cose.get(-3)]);
  const transcript = [wrap(engagement), reader, null];
  const salt = createHash("sha256").update(encode(wrap(transcript))).digest();
  const derive = (pair, label) => hkdfSync("sha256", pair.computeSecret(peer), salt, label, 32);
  const incoming = createDecipheriv("aes-256-gcm", derive(ephemeral, "SKReader"), bytes("000000000000000000000001"));
  const data = establishment.get("data");
  incoming.setAuthTag(data.slice(-16));
  const request = cbor(Buffer.concat([incoming.update(data.slice(0, -16)), incoming.final()]));
  const items = cbor(request.get("docRequests")[0].get("itemsRequest").value);
  const fields = items.get("nameSpaces").get(namespace);
  const response = cbor(Buffer.from(readFixture("iso-mdoc", "annex-d-response.b64").toString(), "base64"));
  const document = response.get("documents")[0];
  const spaces = document.get("issuerSigned").get("nameSpaces");
  spaces.set(namespace, spaces.get(namespace).filter(item =>
    (disclose || [...fields.keys()]).includes(cbor(item.value).get("elementIdentifier"))));
  const signed = document.get("deviceSigned");
  const proof = signed.get("deviceAuth").get("deviceMac");
  const auth = encode(wrap(["DeviceAuthentication", transcript, docType, signed.get("nameSpaces")]));
  if (signature) {
    const pub = device.getPublicKey();
    const key = createPrivateKey({ format: "jwk", key: {
      kty: "EC", crv: "P-256", d: device.getPrivateKey().toString("base64url"),
      x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url"),
    } });
    const headers = encode(new Map([[1, -7]]));
    const input = encode(["Signature1", headers, Buffer.alloc(0), auth]);
    const sig = sign("sha256", input, { key, dsaEncoding: "ieee-p1363" });
    signed.set("deviceAuth", { deviceSignature: [headers, {}, null, sig] });
  } else {
    proof[3] = createHmac("sha256", derive(device, "EMacKey"))
      .update(encode(["MAC0", proof[0], Buffer.alloc(0), auth])).digest();
    if (wrongMac) proof[3][0] ^= 1;
  }
  alter?.(document);
  const outgoing = createCipheriv("aes-256-gcm", derive(ephemeral, "SKDevice"), bytes("000000000000000100000001"));
  const ciphertext = Buffer.concat([outgoing.update(encode(response)), outgoing.final(), outgoing.getAuthTag()]);
  return { bytes: encode({ data: ciphertext, status: 20 }), fields: [...fields], docType: items.get("docType") };
}

import { concatenate, strictUtf8, utf8 } from "./byteCodec.js";
import { IDENTITY_PROVIDERS } from "./authProviders.js";

const IDENTITY_LIMITS = { email: 254, name: 160, subject: 255 };
export const MAX_ENCODED_IDENTITY_BYTES = 4 + Object.values(IDENTITY_LIMITS).reduce((sum, size) => sum + size, 0);

function field(value, maximum) {
  // eslint-disable-next-line no-control-regex -- Reject controls and directional overrides in displayed identity fields.
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error("Invalid attestation identity");
  const bytes = utf8.encode(value);
  if (bytes.length > maximum) throw new Error("Attestation identity is too long");
  return concatenate([new Uint8Array([bytes.length]), bytes]);
}

export function encodeIdentity(identity) {
  const provider = IDENTITY_PROVIDERS[identity?.provider];
  if (!provider || ![identity.provider, "self"].includes(identity.name_source) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(identity.email)) throw new Error("Invalid attestation identity");
  // Provider IDs currently fit in the low nibble. Bit 4 distinguishes
  // provider-asserted names from legacy self-declared names.
  if (provider.id < 1 || provider.id > 15) throw new Error("Provider identifier exceeds compact identity format");
  return concatenate([new Uint8Array([provider.id | (identity.name_source === identity.provider ? 16 : 0)]),
    field(identity.email, IDENTITY_LIMITS.email), field(identity.name, IDENTITY_LIMITS.name), field(identity.subject, IDENTITY_LIMITS.subject)]);
}

export function decodeIdentity(bytes, offset = 0) {
  const start = offset;
  if (offset >= bytes.length) throw new Error("Truncated attestation identity");
  const header = bytes[offset++];
  const providerId = header & 15;
  const provider = Object.keys(IDENTITY_PROVIDERS).find(name => IDENTITY_PROVIDERS[name].id === providerId);
  if (!provider || (header & 0xe0)) throw new Error("Unsupported attestation identity");
  const name_source = header & 16 ? provider : "self";
  const read = () => {
    if (offset >= bytes.length) throw new Error("Truncated attestation identity");
    const size = bytes[offset++];
    if (offset + size > bytes.length) throw new Error("Truncated attestation identity");
    const value = strictUtf8.decode(bytes.subarray(offset, offset + size));
    offset += size;
    return value;
  };
  const identity = { provider, name_source, email: read(), name: read(), subject: read() };
  if (encodeIdentity(identity).length !== offset - start) throw new Error("Invalid attestation identity");
  return { identity, offset };
}


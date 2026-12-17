import { MAX_ENCODED_IDENTITY_BYTES } from "./attestation.js";
import { chunkHeaderBytes, MAX_QR_PAYLOAD_BYTES, sealEnvelopeOverhead } from "./sealFormat.js";

// A page can use a 2x2 watermark grid if its signed record exceeds two QRs.
// The placement/preflight and footer-size checks still decide print viability.
export const MAX_PDF_SEALS = 4;
export function recordCapacity(count, version = "3") {
  return count === 1 ? MAX_QR_PAYLOAD_BYTES : count * (MAX_QR_PAYLOAD_BYTES - chunkHeaderBytes(version));
}
export function recordQrCount(length, version = "3") {
  return length <= MAX_QR_PAYLOAD_BYTES ? 1 : Math.ceil(length / (MAX_QR_PAYLOAD_BYTES - chunkHeaderBytes(version)));
}

export class SignatureBudgetExceeded extends Error {}

export function recordBudget(options = {}) {
  const { version = options.attested ? "4" : "3", multiple = false, maxPageSeals = MAX_PDF_SEALS } = options;
  const header = { version, multiple, pageCount: options.pageCount, issuerDid: options.issuerDid, compactSignature: options.compactSignature };
  const minimumHeader = sealEnvelopeOverhead(header);
  const maximumHeader = sealEnvelopeOverhead({ ...header, identityBytes: MAX_ENCODED_IDENTITY_BYTES });
  const capacity = recordCapacity(maxPageSeals, version);
  return { version, maxPageSeals, minimumHeader, maximumHeader, capacity, fitsHeader: minimumHeader < capacity };
}

// The account identity is unknown when the page commitment is bound. Reserve
// its maximum size and omit optional evidence when the QR count is uncertain.
export function evidenceBodyBudget(baseLength, options = {}) {
  const { version, maxPageSeals, minimumHeader, maximumHeader } = recordBudget(options);
  const needed = recordQrCount(baseLength + minimumHeader, version);
  if (needed > maxPageSeals) return 0;
  const limit = recordCapacity(needed, version) - maximumHeader;
  return baseLength <= limit ? limit : 0;
}

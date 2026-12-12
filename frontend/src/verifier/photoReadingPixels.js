import { scanQrImage } from "../qr/scanQrImage.js";
import { maskQrCode } from "../qr/maskQrCode.js";
import { isQRedEntryLink, qredPayloadFromScanResult } from "../qr/qrPayload.js";
import { decodeSeal } from "../qredVerifier.js";
import { locatePaper } from "../qr/paperGeometry.js";
import { estimatePaperColor } from "../qr/paperColor.js";
import { normalizeWatermarkLuminance } from "../qr/watermarkFilter.js";

export function preparePhotoReadingPixels({ data, width, height }) {
  const source = { data, width, height };
  const corners = locatePaper({ ...source, paperColor: estimatePaperColor(source) });
  const normalized = corners ? normalizeWatermarkLuminance(data, width, height) : null;
  for (let i = 0; i < data.length; i += 4) {
    if (normalized) {
      // Normalize against nearby paper before suppressing pale watermark
      // modules. A soft ramp preserves the edges of dark letters in shadow.
      const luminance = (normalized[i / 4] - 80) * 255 / (174 - 80);
      data[i] = data[i + 1] = data[i + 2] = luminance;
    } else if (Math.min(data[i], data[i + 1], data[i + 2]) > 150)
      data[i] = data[i + 1] = data[i + 2] = 255;
  }
  const codes = [];
  let search = data, qrTurns;
  try {
    for (let count = 0; count < 8; count++) {
      const code = scanQrImage(search, width, height,
        { tryRescaling: false, tryWatermark: false, maxAttempts: 1 });
      if (!code) break;
      const text = qredPayloadFromScanResult(code) || code.data;
      const points = ["topLeftCorner", "topRightCorner", "bottomLeftCorner", "bottomRightCorner"].map(key => code.location?.[key]);
      if (points.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y))) break;
      const box = { x0: Math.min(...points.map(p => p.x)), y0: Math.min(...points.map(p => p.y)),
        x1: Math.max(...points.map(p => p.x)), y1: Math.max(...points.map(p => p.y)) };
      const navigation = isQRedEntryLink(text);
      const known = navigation || decodeSeal(text);
      if (known && qrTurns === undefined) {
        const [left, right] = points;
        const angle = Math.atan2(right.y - left.y, right.x - left.x);
        qrTurns = (4 - Math.round(angle * 2 / Math.PI)) % 4;
      }
      if (known &&
          (box.x1 - box.x0) * (box.y1 - box.y0) < width * height * .2)
        codes.push(navigation ? { ...box, kind: "navigation", symbol: {
          data: code.data, version: code.version, location: code.location,
        } } : box);
      if (search === data) search = new Uint8ClampedArray(data);
      if (!maskQrCode(search, width, height, code)) break;
    }
    return { image: { data, width, height }, codes, corners, qrTurns };
  } finally { if (search !== data) search.fill(0); }
}

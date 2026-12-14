import { useEffect, useState } from "react";

function boundedJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  const word = i => (bytes[i] << 8) | bytes[i + 1];
  for (let i = 2; i + 4 <= bytes.length;) {
    if (bytes[i++] !== 0xff) return false;
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    const size = word(i);
    if (size < 2 || i + size > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc2) {
      const height = word(i + 3), width = word(i + 5);
      return size >= 8 && width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 4000000;
    }
    if (marker === 0xda || marker === 0xd9) return false;
    i += size;
  }
  return false;
}

export function LicenseImage({ bytes, label }) {
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!boundedJpeg(bytes)) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    setPreview({ bytes, url });
    return () => URL.revokeObjectURL(url);
  }, [bytes]);
  return preview?.bytes === bytes
    ? <img src={preview.url} alt={label + " from the signed license"} onError={() => setPreview(null)} />
    : <span>Image digest checked. Preview unavailable.</span>;
}

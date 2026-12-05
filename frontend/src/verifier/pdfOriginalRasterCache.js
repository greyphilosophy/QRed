// A recovered seal sheet can refer to an earlier, otherwise unsealed page.
// Retain a bounded amount of original pixels for that *same* verification.
// Never persist them, alter resolution, or skip re-rendering an evicted page.
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 2;

export function createPdfOriginalRasterCache({ maxBytes = MAX_BYTES, maxPages = MAX_PAGES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
      !Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error("Invalid in-memory PDF raster cache limits");
  }
  const images = new Map();
  let used = 0;
  return {
    remember(pageNumber, image) {
      const bytes = image?.data?.byteLength;
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 ||
          !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytes) return false;
      const existing = images.get(pageNumber);
      if (existing) {
        used -= existing.data.byteLength;
        images.delete(pageNumber);
      }
      while (images.size >= maxPages || used + bytes > maxBytes) {
        const oldest = images.keys().next().value;
        if (oldest === undefined) break;
        used -= images.get(oldest).data.byteLength;
        images.delete(oldest);
      }
      images.set(pageNumber, image);
      used += bytes;
      return true;
    },
    // Always hand callbacks a fresh pixel buffer: they may draw on it or
    // transfer it to a worker. The retained raster itself remains untouched.
    get(pageNumber) {
      const stored = images.get(pageNumber);
      if (!stored) return undefined;
      return { ...stored, data: new Uint8ClampedArray(stored.data),
        bounds: stored.bounds && { ...stored.bounds } };
    },
    get bytes() { return used; },
    get pages() { return images.size; },
  };
}

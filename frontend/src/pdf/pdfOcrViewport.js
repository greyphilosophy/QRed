// The source comparison pass and PDF verifier must sample the same pixels.
// PDF.js uses the displayed rotation; its canvas is rounded up to whole pixels.
export function pdfOcrViewport(page) {
  const base = page.getViewport({ scale: 1, rotation: page.rotate });
  const scale = Math.min(2, 4096 / Math.max(base.width, base.height),
    Math.sqrt(6_000_000 / (base.width * base.height)));
  let viewport = page.getViewport({ scale, rotation: page.rotate });
  const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
  if (width * height > 6_000_000 || Math.max(width, height) > 4096) {
    // Leave enough room for ceil() on both axes. Otherwise the photo snapshot
    // would silently resample this raster after rendering at the area limit.
    const bounded = scale * Math.min(Math.max(1, width - 1) / width, Math.max(1, height - 1) / height);
    viewport = page.getViewport({ scale: bounded, rotation: page.rotate });
  }
  return viewport;
}

// Inspection only. Inputs are visible pixels and observed word geometry;
// neither signed wording nor signed layout belongs in this module.
export const INK_DISCOVERY_LIMITS = Object.freeze({
  maxPixels: 2_500_000, maxMs: 3000, maxTilePixels: 1_572_864,
  maxTileWidth: 1536, maxImagePixels: 60_000_000, maxDimension: 32768,
  maxWords: 8192, maxComponents: 50_000, maxGlyphs: 8192,
  maxTileCandidates: 64, maxRegions: 2, maxTiles: 128,
});

const finiteBox = box => box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
  && box.x0 >= 0 && box.y0 >= 0 && box.x1 > box.x0 && box.y1 > box.y0;
const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const order = (a, b) => b.ink - a.ink || a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0;
const roundEven = value => value % 1 === .5 ? 2 * Math.round(value / 2) : Math.round(value);

export function planInkDiscovery({ width, height } = {}, words = [], { maxPixels = INK_DISCOVERY_LIMITS.maxPixels } = {}) {
  const validSize = Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    && width <= INK_DISCOVERY_LIMITS.maxDimension && height <= INK_DISCOVERY_LIMITS.maxDimension
    && width * height <= INK_DISCOVERY_LIMITS.maxImagePixels;
  const plan = { width, height, totalPixels: validSize ? width * height : 0,
    maxPixels: Number.isFinite(maxPixels) ? Math.max(0, Math.min(INK_DISCOVERY_LIMITS.maxPixels, Math.floor(maxPixels))) : 0,
    observations: [], tiles: [], reason: validSize ? undefined : "invalid-image" };
  if (!validSize) return plan;
  if (!Array.isArray(words) || words.length > INK_DISCOVERY_LIMITS.maxWords) {
    plan.reason = "observation-limit"; return plan;
  }
  const heights = [];
  for (const word of words) {
    if (!word?.bbox) continue;
    const b = word.bbox;
    if (!finiteBox(b) || b.x1 > width || b.y1 > height) { plan.reason = "invalid-observation"; continue; }
    // Deliberately discard every other field, especially the recognized text.
    const bbox = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    plan.observations.push(bbox);
    if (Number.isFinite(word.confidence) && word.confidence >= 85) heights.push(b.y1 - b.y0);
  }
  heights.sort((a, b) => a - b);
  const middle = Math.floor(heights.length / 2);
  // Extreme glyph sizes are outside this detector's validated scale, not a
  // reason to allocate a page-sized kernel or silently rescale its pixels.
  const measured = heights.length ? (heights[middle] + heights[Math.floor((heights.length - 1) / 2)]) / 2 : 20;
  if (measured < 4 || measured > 256) { plan.reason = "unsupported-scale"; return plan; }
  plan.glyphHeight = measured;
  plan.kernel = Math.max(5, Math.min(15, roundEven(measured * .4))) | 1;
  plan.horizontal = Math.max(5, Math.min(31, roundEven(measured))) | 1;
  plan.pad = Math.max(8, roundEven(measured * .6));
  plan.halo = Math.ceil(measured * 2 + plan.pad + plan.kernel - 1 + (plan.horizontal >> 1) + 2);
  const tileWidth = Math.min(width, INK_DISCOVERY_LIMITS.maxTileWidth);
  const stepX = width <= tileWidth ? width : tileWidth - plan.halo * 2;
  const stepY = Math.floor(INK_DISCOVERY_LIMITS.maxTilePixels / tileWidth) - plan.halo * 2;
  if (stepX < 32 || stepY < 32) { plan.reason = "unsupported-scale"; return plan; }
  let reserved = 0;
  for (let y0 = 0; y0 < height; y0 += stepY) for (let x0 = 0; x0 < width; x0 += stepX) {
    const core = { x0, y0, x1: Math.min(width, x0 + stepX), y1: Math.min(height, y0 + stepY) };
    const box = { x0: Math.max(0, core.x0 - plan.halo), y0: Math.max(0, core.y0 - plan.halo),
      x1: Math.min(width, core.x1 + plan.halo), y1: Math.min(height, core.y1 + plan.halo) };
    let pixels = (box.x1 - box.x0) * (box.y1 - box.y0);
    // Count overlap as actual processing. Do not downsample to evade the cap.
    if (plan.tiles.length >= INK_DISCOVERY_LIMITS.maxTiles) {
      plan.reason ||= "pixel-limit"; return plan;
    }
    if (reserved + pixels > plan.maxPixels) {
      // Use a smaller final band at original resolution. Both halos still
      // count, and only the nonoverlapping core is credited as inspected.
      const availableHeight = Math.floor((plan.maxPixels - reserved) / (box.x1 - box.x0));
      const end = Math.min(core.y1, box.y0 + availableHeight - plan.halo);
      if (end - core.y0 >= 32) {
        core.y1 = end; box.y1 = Math.min(height, end + plan.halo);
        pixels = (box.x1 - box.x0) * (box.y1 - box.y0);
        plan.tiles.push({ index: plan.tiles.length, box, core, pixels });
      }
      plan.reason ||= "pixel-limit"; return plan;
    }
    plan.tiles.push({ index: plan.tiles.length, box, core, pixels }); reserved += pixels;
  }
  return plan;
}

function luminance(data, i) {
  // Pillow's fixed-point RGB luminance, used by the frozen experiment. Alpha
  // is composited on white as displayed; the supplied buffer is never edited.
  const gray = (19595 * data[i] + 38470 * data[i + 1] + 7471 * data[i + 2] + 32768) >> 16;
  return Math.round((gray * data[i + 3] + 255 * (255 - data[i + 3])) / 255);
}

function filterAxis(input, output, width, height, radius, horizontal, maximum, queue, check) {
  const length = horizontal ? width : height, rows = horizontal ? height : width;
  for (let row = 0; row < rows; row++) {
    if ((row & 31) === 0) check();
    let head = 0, tail = 0;
    const value = virtual => {
      // Half-sample symmetric boundary, matching scipy.ndimage's reflect.
      let p = virtual;
      while (p < 0 || p >= length) p = p < 0 ? -p - 1 : length * 2 - p - 1;
      return input[horizontal ? row * width + p : p * width + row];
    };
    for (let p = -radius; p < length + radius; p++) {
      const next = value(p);
      while (tail > head && (maximum ? value(queue[tail - 1]) <= next : value(queue[tail - 1]) >= next)) tail--;
      queue[tail++] = p;
      const out = p - radius;
      if (out < 0) continue;
      while (queue[head] < out - radius) head++;
      output[horizontal ? row * width + out : out * width + row] = value(queue[head]);
    }
  }
}

export function createInkDiscoveryWorkspace(pixels, dimension) {
  if (!Number.isSafeInteger(pixels) || pixels < 1 || pixels > INK_DISCOVERY_LIMITS.maxTilePixels
      || !Number.isSafeInteger(dimension) || dimension < 1 || dimension > INK_DISCOVERY_LIMITS.maxDimension) {
    throw new RangeError("Invalid inspection workspace");
  }
  return { gray: new Uint8Array(pixels), work: new Uint8Array(pixels), ink: new Uint8Array(pixels),
    queue: new Int32Array(pixels), deque: new Int32Array(dimension + 32) };
}

// Memory is bounded by one tile: RGBA 4 B/pixel, three byte arrays, one
// 32-bit flood queue = 11 B/pixel, plus <=8192 glyph records and a line deque.
// The client retains at most one transferred tile. No page-sized work arrays.
export function inspectInkTile(image, tile, plan, { deadline = Infinity, now = () => performance.now(), workspace } = {}) {
  const { data, width, height } = image || {};
  const result = { index: tile?.index, regions: [], complete: false, scannedPixels: 0, processedPixels: 0 };
  if (!finiteBox(tile?.box) || !finiteBox(tile?.core) || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || width > INK_DISCOVERY_LIMITS.maxTileWidth || !Number.isInteger(tile.index) || tile.index < 0 || tile.index >= INK_DISCOVERY_LIMITS.maxTiles
      || width * height > INK_DISCOVERY_LIMITS.maxTilePixels || data?.length !== width * height * 4
      || width !== tile.box.x1 - tile.box.x0 || height !== tile.box.y1 - tile.box.y0
      || !ArrayBuffer.isView(data) || data.BYTES_PER_ELEMENT !== 1 || !(plan?.glyphHeight >= 4 && plan.glyphHeight <= 256)
      || !Number.isSafeInteger(plan.width) || !Number.isSafeInteger(plan.height) || plan.width < 1 || plan.height < 1
      || plan.width > INK_DISCOVERY_LIMITS.maxDimension || plan.height > INK_DISCOVERY_LIMITS.maxDimension
      || plan.width * plan.height > INK_DISCOVERY_LIMITS.maxImagePixels
      || plan.kernel !== (Math.max(5, Math.min(15, roundEven(plan.glyphHeight * .4))) | 1)
      || plan.horizontal !== (Math.max(5, Math.min(31, roundEven(plan.glyphHeight))) | 1)
      || plan.pad !== Math.max(8, roundEven(plan.glyphHeight * .6))
      || tile.box.x1 > plan.width || tile.box.y1 > plan.height
      || tile.core.x0 < tile.box.x0 || tile.core.y0 < tile.box.y0 || tile.core.x1 > tile.box.x1 || tile.core.y1 > tile.box.y1
      || !Array.isArray(plan.observations) || plan.observations.length > INK_DISCOVERY_LIMITS.maxWords
      || plan.observations.some(b => !finiteBox(b) || b.x1 > plan.width || b.y1 > plan.height)) {
    return { ...result, reason: "invalid-tile" };
  }
  const expired = new Error("deadline"), limited = new Error("component-limit");
  const check = () => { if (now() >= deadline) throw expired; };
  const count = width * height;
  const scratch = workspace || createInkDiscoveryWorkspace(count, Math.max(width, height));
  if (![scratch.gray, scratch.work, scratch.ink].every(a => a instanceof Uint8Array && a.length >= count)
      || !(scratch.queue instanceof Int32Array) || scratch.queue.length < count
      || !(scratch.deque instanceof Int32Array) || scratch.deque.length < Math.max(width, height) + plan.kernel + 2) {
    return { ...result, reason: "invalid-workspace" };
  }
  const gray = scratch.gray.subarray(0, count), work = scratch.work.subarray(0, count), ink = scratch.ink.subarray(0, count);
  const { queue, deque } = scratch;
  let components = 0, groups = 0, candidateCount = 0, boundaryClipped = false;
  const glyphs = [];
  result.processedPixels = count;
  try {
    for (let p = 0; p < count; p++) { if ((p & 8191) === 0) check(); gray[p] = luminance(data, p * 4); }
    const radius = plan.kernel >> 1;
    filterAxis(gray, work, width, height, radius, true, true, deque, check);
    filterAxis(work, gray, width, height, radius, false, true, deque, check);
    filterAxis(gray, work, width, height, radius, true, false, deque, check);
    filterAxis(work, gray, width, height, radius, false, false, deque, check);
    for (let p = 0; p < count; p++) { if ((p & 8191) === 0) check(); ink[p] = gray[p] - luminance(data, p * 4) >= 18 ? 1 : 0; }
    for (const [index, box] of plan.observations.entries()) {
      if ((index & 63) === 0) check();
      const x0 = Math.max(0, Math.trunc(box.x0) - 3 - tile.box.x0), x1 = Math.min(width, Math.trunc(box.x1) + 3 - tile.box.x0);
      const y0 = Math.max(0, Math.trunc(box.y0) - 3 - tile.box.y0), y1 = Math.min(height, Math.trunc(box.y1) + 3 - tile.box.y0);
      if (x1 <= x0 || y1 <= y0) continue;
      for (let y = y0; y < y1; y++) {
        if ((y & 31) === 0) check();
        ink.fill(0, y * width + x0, y * width + x1);
      }
    }
    function flood(array, start, target, visit) {
      let head = 0, tail = 1; queue[0] = start; array[start] = 0;
      while (head < tail) {
        if ((head & 8191) === 0) check();
        const p = queue[head++], x = p % width, y = Math.floor(p / width);
        visit(p, x, y);
        const add = next => { if (array[next] === target) { array[next] = 0; queue[tail++] = next; } };
        if (x > 0) add(p - 1); if (x + 1 < width) add(p + 1);
        if (y > 0) add(p - width); if (y + 1 < height) add(p + width);
      }
      return tail;
    }
    // Visit each residual component once. Qualifying pixels are preserved in
    // a separate byte array; the flood queue is reused for all components.
    gray.fill(0);
    for (let p = 0; p < count; p++) {
      if ((p & 8191) === 0) check();
      if (!ink[p]) continue;
      if (++components > INK_DISCOVERY_LIMITS.maxComponents) throw limited;
      let x0 = width, y0 = height, x1 = 0, y1 = 0;
      const pixels = flood(ink, p, 1, (_, x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); });
      const gh = y1 - y0, gw = x1 - x0;
      if (gh < plan.glyphHeight * .2 || gh > plan.glyphHeight * 2 || gw > plan.glyphHeight * 4
          || pixels < Math.max(5, plan.glyphHeight * .3)) continue;
      if (glyphs.length >= INK_DISCOVERY_LIMITS.maxGlyphs) throw limited;
      for (let i = 0; i < pixels; i++) gray[queue[i]] = 1;
      glyphs.push({ x0, y0, x1, y1 });
    }
    // Rectangular dilation, separable and bounded. Outside is zero, as in the
    // frozen binary morphology. Only original qualifying ink sets the bounds.
    const horizontal = plan.horizontal >> 1;
    for (let y = 0; y < height; y++) {
      if ((y & 31) === 0) check();
      let active = 0;
      for (let x = -horizontal; x < width + horizontal; x++) {
        if (x >= 0 && x < width) active += gray[y * width + x];
        const old = x - plan.horizontal;
        if (old >= 0 && old < width) active -= gray[y * width + old];
        const out = x - horizontal;
        if (out >= 0 && out < width) work[y * width + out] = active ? 1 : 0;
      }
    }
    for (let y = 0; y < height; y++) {
      if ((y & 31) === 0) check();
      for (let x = 0; x < width; x++) ink[y * width + x] = work[y * width + x]
        || (y > 0 && work[(y - 1) * width + x]) || (y + 1 < height && work[(y + 1) * width + x]) ? 1 : 0;
    }
    for (let p = 0; p < count; p++) {
      if ((p & 8191) === 0) check();
      if (!ink[p]) continue;
      if (++groups > INK_DISCOVERY_LIMITS.maxComponents) throw limited;
      let x0 = width, y0 = height, x1 = 0, y1 = 0, pixels = 0;
      flood(ink, p, 1, (i, x, y) => {
        if (!gray[i]) return;
        pixels++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
      });
      if (pixels < plan.glyphHeight * 3) continue;
      const gh = y1 - y0, gw = x1 - x0;
      if (gh > plan.glyphHeight * 2 || gw < plan.glyphHeight * 3 || gw < gh * 3) continue;
      const chars = glyphs.filter(g => x0 <= g.x0 && y0 <= g.y0 && x1 >= g.x1 && y1 >= g.y1).length;
      if (chars < 5) continue;
      const global = { x0: x0 + tile.box.x0, y0: y0 + tile.box.y0, x1: x1 + tile.box.x0, y1: y1 + tile.box.y0 };
      const cx = (global.x0 + global.x1) / 2, cy = (global.y0 + global.y1) / 2;
      if (cx < tile.core.x0 || cx >= tile.core.x1 || cy < tile.core.y0 || cy >= tile.core.y1) continue;
      const bbox = { x0: Math.max(0, global.x0 - plan.pad), y0: Math.max(0, global.y0 - plan.pad),
        x1: Math.min(plan.width, global.x1 + plan.pad), y1: Math.min(plan.height, global.y1 + plan.pad) };
      if (plan.observations.some(b => overlaps(b, bbox))) continue;
      const clipped = (tile.box.x0 > 0 && x0 <= radius * 2) || (tile.box.y0 > 0 && y0 <= radius * 2)
        || (tile.box.x1 < plan.width && x1 >= width - radius * 2) || (tile.box.y1 < plan.height && y1 >= height - radius * 2);
      boundaryClipped ||= clipped;
      candidateCount++;
      result.regions.push({ bbox, ink: pixels, glyphs: chars, inkHeight: gh, ...(clipped ? { boundaryClipped: true } : {}) });
      result.regions.sort(order);
      if (result.regions.length > INK_DISCOVERY_LIMITS.maxTileCandidates) result.regions.pop();
    }
    result.scannedPixels = (tile.core.x1 - tile.core.x0) * (tile.core.y1 - tile.core.y0);
    result.complete = candidateCount <= INK_DISCOVERY_LIMITS.maxTileCandidates && !boundaryClipped;
    if (!result.complete) result.reason = boundaryClipped ? "tile-boundary" : "candidate-limit";
  } catch (error) {
    if (error !== expired && error !== limited) throw error;
    result.reason = error.message;
  }
  result.diagnostics = { components, glyphs: glyphs.length, groups, candidateCount };
  return result;
}

export function finishInkDiscovery(plan, results = [], reason) {
  const byIndex = new Map();
  for (const row of results) if (Number.isInteger(row?.index) && row.index >= 0 && row.index < plan.tiles.length) byIndex.set(row.index, row);
  const rows = [...byIndex.values()], regions = rows.flatMap(row => row.regions || []).filter(r => finiteBox(r.bbox)).sort(order);
  // Center ownership prevents ordinary tile duplicates. Keep disjoint regions;
  // suppress only essentially identical overlap from boundary components.
  const selected = [];
  for (const region of regions) {
    const area = b => (b.x1 - b.x0) * (b.y1 - b.y0);
    if (selected.some(other => {
      const a = region.bbox, b = other.bbox;
      const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
      return overlap >= Math.max(area(a), area(b)) * .85;
    })) continue;
    selected.push(region);
  }
  const coverage = { scannedPixels: rows.reduce((n, row) => n + (row.scannedPixels || 0), 0), totalPixels: plan.totalPixels,
    processedPixels: rows.reduce((n, row) => n + (row.processedPixels || 0), 0), tiles: rows.length, plannedTiles: plan.tiles.length };
  const incomplete = reason || plan.reason || rows.find(row => !row.complete)?.reason
    || (coverage.scannedPixels < plan.totalPixels ? "incomplete" : undefined)
    || (selected.length > INK_DISCOVERY_LIMITS.maxRegions ? "candidate-limit" : undefined);
  return { regions: selected.slice(0, INK_DISCOVERY_LIMITS.maxRegions), complete: !incomplete,
    ...(incomplete ? { reason: incomplete } : {}), coverage, candidateCount: selected.length };
}

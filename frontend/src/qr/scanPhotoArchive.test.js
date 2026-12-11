import { describe, expect, it, vi } from "vitest";
import { downloadZip } from "client-zip";
import { getScanPhotoMetadata, SCAN_METADATA_SCHEMA } from "./scanPhotoMetadata.js";
import { isScanPhotoZip, readScanPhotoZip } from "./scanPhotoArchive.js";

function zip(entries) {
  return downloadZip(entries.map(([name, input]) => ({ name, input }))).blob();
}

// Change only the directory declarations for entries that must never be
// opened. This exercises the real ZIP parser without allocating 320 MB.
async function declareDeflate(file, sizes) {
  const buffer = await file.arrayBuffer(), view = new DataView(buffer);
  // A classic ZIP ends with a 22-byte record when there is no comment.
  let offset = view.getUint32(buffer.byteLength - 22 + 16, true);
  for (const size of sizes) {
    expect(view.getUint32(offset, true)).toBe(0x02014b50);
    if (size) {
      view.setUint16(offset + 10, 8, true);
      if (size.compressed) view.setUint32(offset + 20, size.compressed, true);
      view.setUint32(offset + 24, size.expanded, true);
    }
    const name = view.getUint16(offset + 28, true), extra = view.getUint16(offset + 30, true);
    offset += 46 + name + extra + view.getUint16(offset + 32, true);
  }
  return new Blob([buffer]);
}

describe("opening a saved scan", () => {
  it("recognizes ZIPs returned by a file provider with a generic type or name", () => {
    expect(isScanPhotoZip({ name: "QRed-scan-photo (2).ZIP", type: "application/octet-stream" })).toBe(true);
    expect(isScanPhotoZip({ name: "download", type: "application/zip" })).toBe(true);
    expect(isScanPhotoZip({ name: "exposure-01.jpg", type: "image/jpeg" })).toBe(false);
  });

  it("reads the first numbered exposure of an older archive regardless of entry order", async () => {
    const entries = [
      ["scan/exposure-03.bin", new Uint8Array([3, 0, 9])],
      ["__MACOSX/scan/._exposure-01.jpg", "metadata"],
      ["scan/exposure-02.PNG", new Uint8Array([2, 0, 8])],
      ["scan/exposure-01.jpg", new Uint8Array([1, 0, 7])],
    ];
    const photo = await readScanPhotoZip(await zip(entries));
    expect(photo.type).toBe("image/jpeg");
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([1, 0, 7]);
  });

  it.each([
    ["exposure-01.jpg", "image/jpeg"],
    ["exposure-01.bin", "application/octet-stream"],
    ["QRed-scan-photo (9).jpeg", "image/jpeg"],
  ])("opens a single original photo named %s", async (name, type) => {
    const photo = await readScanPhotoZip(await zip([[name, "original"]]));
    expect(photo.type).toBe(type);
    expect(await photo.text()).toBe("original");
  });

  it.each([
    [[]],
    [["page-1.jpg", "page-2.jpg"]],
    [["exposure-01.jpg", "exposure-03.jpg"]],
    [["exposure-01.jpg", "exposure-01.png"]],
    [["document.pdf"]],
  ])("rejects a ZIP without a single usable capture (%j)", async names => {
    const file = await zip(names.map(name => [name, "data"]));
    await expect(readScanPhotoZip(file)).rejects.toThrow("one numbered exposure stack");
  });

  // Only ZIP metadata reads are capped at 1 MiB. A larger camera original
  // must stay a Blob slice. Reject an oversized directory before reading it,
  // even when all the excess names would later be filtered out.
  it.each([0, 1])("bounds directory reads at 1 MiB (extra bytes: %i)", async extra => {
    const limit = 1024 * 1024;
    const name = "exposure-01.jpg";
    const original = new Uint8Array(limit + 1);
    original[limit] = 73;
    // A classic ZIP directory record uses 46 fixed bytes plus its ASCII
    // name. Spread the padding across names shorter than 65536 bytes.
    const padding = limit + extra - (46 + name.length);
    const hidden = Array.from({ length: 17 }, (_, i) => {
      const length = i < 16 ? 62000 : padding - 16 * 62000;
      return [("." + i).padEnd(length - 46, "x"), "ignored"];
    });
    const file = await zip([[name, original], ...hidden]);
    const directory = new DataView(await file.slice(-22).arrayBuffer());
    expect(directory.getUint32(12, true)).toBe(limit + extra);
    const slice = vi.spyOn(file, "slice");
    if (extra) {
      await expect(readScanPhotoZip(file)).rejects.toThrow("This ZIP could not be opened");
      expect(slice.mock.calls.every(([start, end]) => end - start <= limit)).toBe(true);
    } else {
      const photo = await readScanPhotoZip(file);
      expect(photo.size).toBe(original.length);
      expect(new Uint8Array(await photo.slice(-1).arrayBuffer())[0]).toBe(original[limit]);
      const index = slice.mock.calls.findIndex(([start, end]) => end - start === original.length);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(photo).toBe(slice.mock.results[index].value);
    }
  });

  // The reader requests the 30-byte local file header when it opens an entry.
  // Repacked captures can require extra storage for every compressed
  // exposure. Count their declared expanded sizes together before opening
  // any entry. Stored originals use slices and consume none of that budget.
  it.each([0, 1])("bounds combined inflation at 320 MB (extra bytes: %i)", async extra => {
    const file = await zip([
      ["exposure-01.jpg", "original"], ["exposure-02.jpg", "unused"], ["exposure-03.jpg", "unused"],
    ]);
    const repacked = await declareDeflate(file, [null, { expanded: 160_000_000 }, { expanded: 160_000_000 + extra }]);
    const slice = vi.spyOn(repacked, "slice");
    if (extra) {
      await expect(readScanPhotoZip(repacked)).rejects.toThrow("compressed scan is too large");
      expect(slice.mock.calls.some(([start, end]) => end - start === 30)).toBe(false);
    } else {
      expect(await (await readScanPhotoZip(repacked)).text()).toBe("original");
      expect(slice).toHaveBeenCalledWith(0, 30); // First local file header.
    }
  });

  // Reject oversized sidecar declarations before opening the metadata
  // stream. A parse failure after reading it would also give null metadata.
  it.each([
    ["at both limits", null],
    ["over the expanded limit", { expanded: 32769 }],
    ["over the compressed limit", { expanded: 32768, compressed: 32769 }],
  ])("opens the original with a sidecar %s", async (_, declaration) => {
    const name = "exposure-01.jpg";
    const metadata = { schema: SCAN_METADATA_SCHEMA, version: 1, capture: { trigger: "manual" } };
    const manifest = JSON.stringify({ schema: "qred-scan-archive", version: 1, photos: [{ name, metadata }] });
    const file = await zip([["qred-scan.json", manifest.padEnd(32768)], [name, "original"]]);
    const archive = declaration ? await declareDeflate(file, [declaration]) : file;
    const slice = vi.spyOn(archive, "slice");
    const photo = await readScanPhotoZip(archive);
    expect(await photo.text()).toBe("original");
    if (declaration) {
      expect(slice).not.toHaveBeenCalledWith(0, 30);
      expect(getScanPhotoMetadata(photo)).toBeNull();
    } else {
      expect(slice).toHaveBeenCalledWith(0, 30);
      expect(getScanPhotoMetadata(photo)).toMatchObject(metadata);
    }
  });

  it("reports invalid archives and respects cancellation", async () => {
    const file = new Blob(["invalid ZIP"]);
    await expect(readScanPhotoZip(file)).rejects.toThrow("This ZIP could not be opened");
    await expect(readScanPhotoZip(file, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });
});

export const isPaperPdf = file => file?.type === "application/pdf" || /\.pdf$/i.test(file?.name || "");
export const isPaperFile = file => isPaperPdf(file) || /^image\/(jpeg|png|webp)$/.test(file?.type);

export function isMdocFile(file) {
  return /\.(?:mdoc|cbor)$/i.test(file.name) ||
    ["application/cbor", "application/vnd.iso.mdoc"].includes(file.type);
}

export function isHealthCardFile(file) {
  return /\.smart-health-card$/i.test(file.name) || file.type === "application/smart-health-card";
}

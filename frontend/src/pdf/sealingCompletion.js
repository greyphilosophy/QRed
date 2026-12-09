function sealingMessages({ footerPages = [], footerReasons = {}, sheetCount = 0, sheetPages = [], ocrUnavailablePages = [] }) {
  const messages = ocrUnavailablePages.length
    ? [`OCR was unavailable on page(s) ${ocrUnavailablePages.join(", ")}. Their seals use the PDF text or visual reference. Load the English reader and seal again to include image lettering.`]
    : [];
  if (sheetCount) return [...messages, `Appended ${sheetCount} seal sheet${sheetCount === 1 ? "" : "s"} containing the whole document. Scan their large codes in any order, then photograph the ${sheetPages.length} original page${sheetPages.length === 1 ? "" : "s"}.`];
  if (!footerPages.length) return messages;
  return [...messages, `Clear footer added to page(s) ${footerPages.join(", ")} to keep seals readable.`,
    ...footerPages.filter(page => footerReasons[page]).map(page => `Page ${page}: ${footerReasons[page]}`)];
}

export function completeSealedPdfDownload(fileName, result) {
  const { blob, sealResult, flattenedFieldCount } = result;
  const outputName = fileName.replace(/\.pdf$/i, "") + ".qred-sealed.pdf";
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = outputName;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
  if (typeof window !== "undefined" && window.__qredTestMode === true) {
    window.__lastSealResult = sealResult;
  }
  return [
    `Sealed ${fileName} in this browser.`,
    `Download started: ${outputName}`,
    ...sealingMessages(result),
    ...(flattenedFieldCount ? [`Flattened ${flattenedFieldCount} form field(s). Check the values in your sealed copy.`] : []),
  ].join("\n");
}

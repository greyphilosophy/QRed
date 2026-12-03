import { useEffect, useState } from "react";
import { renderPdfPagePhoto } from "./pdfPagePhoto.js";

export function usePdfPagePreview(file, pageNumber, renderPage = renderPdfPagePhoto) {
  const [preview, setPreview] = useState(null), [failure, setFailure] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    let url;
    setPreview(null); setFailure(null);
    if (file && pageNumber) Promise.resolve().then(() => renderPage(file, pageNumber, controller.signal)).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ url, pageNumber, file });
    }).catch(cause => { if (!controller.signal.aborted) setFailure({ file, pageNumber,
      message: `Could not display this PDF page. ${cause.message}` }); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [file, pageNumber, renderPage]);
  return { url: preview && preview.file === file && preview.pageNumber === pageNumber ? preview.url : null,
    error: failure && failure.file === file && failure.pageNumber === pageNumber ? failure.message : "" };
}

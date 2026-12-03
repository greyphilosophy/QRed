/* eslint-disable no-unused-vars */
import React from "react";
import { createRoot } from "react-dom/client";
import { PdfSealInput } from "./PdfSealInput.jsx";

export function mountPdfSealInput(element, _onSeal, check) {
  const root = createRoot(element);
  const update = session => root.render(<PdfSealInput check={check} session={session} />);
  update(0);
  return { update, destroy: () => root.unmount() };
}

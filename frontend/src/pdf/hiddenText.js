import { AnnotationMode, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

// The low two bits select fill, stroke, both or neither. The high bit
// adds the glyphs to the clipping path without changing this paint rule.
export async function hasInvisibleText(page) {
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const stack = [];
  let state = { mode: 0, fill: 1, stroke: 1 };
  for (let i = 0; i < fnArray.length; i++) {
    switch (fnArray[i]) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push({ ...state });
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        state = stack.pop() ?? state;
        break;
      case OPS.setTextRenderingMode:
        state.mode = argsArray[i][0] & 3;
        break;
      case OPS.setGState:
        for (const [name, value] of argsArray[i][0]) {
          if (name === "ca") state.fill = value;
          if (name === "CA") state.stroke = value;
        }
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        if ((state.mode === 3 || state.mode === 0 && !state.fill || state.mode === 1 && !state.stroke ||
             state.mode === 2 && !state.fill && !state.stroke) &&
            argsArray[i][0].some(glyph => glyph?.unicode?.trim())) return true;
        break;
    }
  }
  return false;
}

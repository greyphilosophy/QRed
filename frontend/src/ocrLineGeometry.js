function adjacentWords(left, right) {
  const a = left?.bbox, b = right?.bbox;
  if (!a || !b) return false;
  const ah = a.y1 - a.y0, bh = b.y1 - b.y0;
  if (!(ah > 0 && bh > 0)) return false;
  const smaller = Math.min(ah, bh), larger = Math.max(ah, bh);
  const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const gap = Math.max(0, b.x0 - a.x1, a.x0 - b.x1);
  const shortWord = ah < bh ? left : right;
  // Punctuation and script digits/indices can sit above, below or midway
  // through letter boxes. Keep them attached even when weak; splitting them
  // off could sign a different phrase or numeric expression. These are only
  // observed token classes, never signed wording or confidence-based guesses.
  const smallAttachment = smaller <= larger * .5 &&
    (/^[\p{P}\p{S}]{1,3}$/u.test(shortWord.text) || /^[-+−]?\p{N}+$/u.test(shortWord.text) || /^\p{L}$/u.test(shortWord.text));
  const sameRow = overlap >= smaller * .5 || (smallAttachment && overlap >= -larger * .25);
  // A tall mark can enclose every letter vertically while sitting on a very
  // different baseline. Aligned mixed-size text and small attachments remain
  // together; containment alone does not join a pictogram to ordinary letters.
  const compatibleHeight = larger <= 2 * smaller || Math.abs(a.y1 - b.y1) <= smaller * .5 || smallAttachment;
  // A shared OCR line ID can span columns or a pictogram and its lettering.
  // Allow ordinary word spacing and small inline punctuation without using
  // confidence or the expected wording to decide which tokens belong.
  return sameRow && compatibleHeight && gap <= Math.max(3 * smaller, larger);
}

// Preserve the engine's order and every observation; only split unsupported
// joins. Ratios work in both normalized source coordinates and photo pixels.
export function splitOcrLine(items, wordFor = item => item) {
  const fragments = [];
  for (const item of items) {
    const previous = fragments.at(-1);
    if (previous && adjacentWords(wordFor(previous.at(-1)), wordFor(item))) previous.push(item);
    else fragments.push([item]);
  }
  return fragments;
}

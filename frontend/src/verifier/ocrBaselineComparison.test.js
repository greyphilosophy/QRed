import { createCanvas } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import { ocrCropHash, ocrWitnessBox } from "../ocrBaselinePixels.js";
import { observeSealedOcr } from "./ocrBaselineComparison.js";
import { comparePageReading } from "./photoReading.js";
import { createReviewItems } from "./reviewFindings.js";

async function example(outside = false) {
  const canvas = createCanvas(400, 400), ctx = canvas.getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, 400, 400);
  const text = "Top anchor\nMiddle anchor\nAmount 100\nBottom anchor";
  const layout = { mode: 3, lines: [.1,.3,.5,.85].map(y => ({ x: .1, y, width: .55, height: .04 })) };
  const word = (text, x,y,w) => ({ text, confidence: 96, lineId: String(y), bbox: {x0:x,y0:y,x1:x+w,y1:y+10} });
  const words = [word("Top",42,42,20),word("anchor",68,42,40),word("Middle",42,122,40),word("anchor",88,122,40),
    word("Amount",42,202,42),word(outside ? "100" : "900",100,202,28),word("Bottom",42,342,40),word("anchor",88,342,40)];
  if (outside) words.push(word("/",300,270,8));
  const w = outside ? words.at(-1) : words[5];
  w.confidence = 62;
  const source = { text: w.text, confidence: 66, line: outside ? null : 2, bbox: {...w.bbox} };
  ctx.fillStyle = "black"; ctx.fillRect(w.bbox.x0,w.bbox.y0,2,10);
  source.inkHash = await ocrCropHash(ctx, ocrWitnessBox(source, layout.lines,400,400));
  const evidence = { text,width:200,height:200,layout,ocrBaseline:{profile:1,width:400,height:400,words:[source]} };
  const corners = [[0,0],[400,0],[400,400],[0,400]].map(([x,y])=>({x,y}));
  const observe = (pdfPage = true) => observeSealedOcr(canvas, words, { text, evidence, pdfPage }, corners);
  async function compare({ pdfPage = true, after } = {}) {
    const sealedOcr = await observe(pdfPage);
    return comparePageReading(text,{words:after?.(words) || words,corners,sealedOcr},canvas,evidence);
  }
  return {canvas,ctx,words,source,evidence,compare,observe};
}

// OCR agreement is useful even if a watermark or a rescan changed
// pixels. It does not establish that a changed value could not give the
// same OCR result. Show both readings, without an alteration verdict.
it("resolves a repeated wrong digit only when the signed row image matches", async () => {
  const sample = await example(), same = await sample.compare();
  expect(same).toMatchObject({status:"matches",baselineMatchCount:1});
  expect(createReviewItems(same)).toEqual([]);
  // Same OCR, confidence and geometry after an ink change: this is a collision.
  sample.ctx.fillStyle = "#fafafa"; sample.ctx.fillRect(102,203,1,1);
  const collision = await sample.compare(), items = createReviewItems(collision);
  expect(collision).toMatchObject({status:"uncertain",baselineMatchCount:0});
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({reason:"Same OCR reading at sealing",
    difference:{expected:"100",observed:"900",observations:[{before:66,now:62,text:"900"}]}});
});

// Only the original, whole-page reading participates. A retry that happens
// to reproduce signed wording is not a second observation of the baseline.
// A later OCR pass creates new word objects: never transfer corroboration
// across a replacement, even when the replacement reads the same text.
it("does not waive neighboring ink changes or reuse a witness for a different OCR pass", async () => {
  const sample = await example();
  sample.ctx.fillStyle="black"; sample.ctx.fillRect(50,202,2,2);
  expect((await sample.compare()).status).toBe("uncertain");
  sample.ctx.fillStyle="white"; sample.ctx.fillRect(50,202,2,2);
  const retried = await sample.compare({after: words => words.map(w=>({...w}))});
  expect(retried.status).not.toBe("matches");
  expect(retried.differences[0].review).not.toBe("sourceConsistent");
});

it("keeps changed numbers, moved words and additions in review", async () => {
  const sample = await example();
  sample.words[5].text="800";
  expect((await sample.compare()).differences).toContainEqual(expect.objectContaining({expected:"100",observed:"800"}));
  sample.words[5].text="900"; sample.words[5].bbox.x0++;
  expect((await sample.compare()).differences[0].review).not.toBe("sourceConsistent");
  sample.words[5].bbox.x0--; sample.words.push({text:"VOID",confidence:98,bbox:{x0:280,y0:270,x1:307,y1:280}});
  const changed = await sample.compare();
  expect(changed.status).not.toBe("matches");
  expect(createReviewItems(changed).some(item=>item.difference.observed==="VOID")).toBe(true);
});

it("keeps missing weak artwork visible and rejects ambiguous word associations", async () => {
  const sample = await example(true);
  expect(createReviewItems(await sample.compare())).toEqual([]);
  const art = sample.words.pop();
  expect(createReviewItems(await sample.compare())[0]).toMatchObject({reason:"Sealing-time reading not found",difference:{sourceReading:"/"}});
  sample.words.push(art,{...art,text:"1"});
  expect((await sample.compare()).status).not.toBe("matches");
});

it("uses photographic registration only to describe a repeat, never to claim identical pixels", async () => {
  const photo = await (await example()).compare({pdfPage:false});
  expect(photo.status).not.toBe("matches");
  expect(createReviewItems(photo)[0].reason).toBe("Same OCR reading at sealing");
});

// A wide OCR box can have its center outside a signed row but still cover
// its lettering. Even one pixel of overlap rules out independent artwork.
it.each([259, 260])("checks the signed row edge before corroborating artwork at x=%i", async x0 => {
  const { ctx, words, source, observe } = await example(true);
  const art = words.at(-1);
  art.bbox = { x0, y0: 202, x1: 340, y1: 212 };
  source.bbox = { ...art.bbox };
  source.inkHash = await ocrCropHash(ctx, source.bbox);
  const present = await observe();
  expect(present.observations.map(item => item.word)).toEqual(x0 === 260 ? [art] : []);
  words.pop();
  const absent = await observe();
  expect(absent.missing).toEqual(x0 === 260 ? [{ text: art.text, box: source.bbox }] : []);
});

// Overlapping logo boxes do not make an exact association ambiguous.
// Keep the neighboring addition in review. Two candidates in the same
// box, however, cannot safely corroborate either reading.
it("retains an overlapping addition without losing the original artwork match", async () => {
  const { words, compare, observe } = await example(true);
  const art = words.at(-1);
  const addition = { ...art, text: "VOID", confidence: 98, bbox: { ...art.bbox, x0: 306, x1: 335 } };
  words.push(addition);
  const proof = await observe();
  expect(proof.observations).toHaveLength(1);
  expect(proof.observations[0].word).toBe(art);
  expect(proof.observations[0].samePixels).toBe(true);
  const [item] = createReviewItems(await compare());
  expect(item.difference).toMatchObject({ observed: "/ VOID", boxes: [art.bbox, addition.bbox] });
  addition.bbox = { ...art.bbox };
  expect((await observe()).observations).toEqual([]);
  expect(createReviewItems(await compare())[0].difference.observed).toContain("VOID");
});

// An unreadable crop cannot corroborate the sealed OCR reading. Keep the
// discrepancy visible even when the current text and coordinates still agree.
it.each(["throw", "short", "unsupported", "transparent"])("keeps a digit in review after a %s pixel read", async mode => {
  const { ctx, compare, source, evidence } = await example();
  expect(createReviewItems(await compare())).toEqual([]);
  const read = ctx.getImageData.bind(ctx);
  ctx.getImageData = (...args) => {
    if (mode === "throw") throw new Error("Fictional unreadable surface");
    const { data } = read(...args);
    if (mode === "unsupported") return { data: new Uint8Array(data) };
    if (mode === "short") return { data: data.slice(0, -4) };
    data[data.length - 1] = 0;
    return { data };
  };
  const witness = ocrWitnessBox(source, evidence.layout.lines, 400, 400);
  expect(await ocrCropHash(ctx, witness)).toBeNull();
  const result = await compare();
  expect(result).toMatchObject({ status: "uncertain", baselineMatchCount: 0 });
  expect(createReviewItems(result)[0].difference).toMatchObject({ expected: "100", observed: "900" });
});

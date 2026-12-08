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
  async function compare({ pdfPage = true, after } = {}) {
    const sealedOcr = await observeSealedOcr(canvas,words,{text,evidence,pdfPage},corners);
    return comparePageReading(text,{words:after?.(words) || words,corners,sealedOcr},canvas,evidence);
  }
  return {canvas,ctx,words,source,evidence,compare};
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

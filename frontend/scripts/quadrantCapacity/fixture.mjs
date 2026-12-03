import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { createQRedQrSymbol } from '../../src/qredQr.js';
import { pageWatermarkRegions } from '../../src/qr/pageAlignedScan.js';

// Optical benchmark ONLY. The signed fictional record is an immutable payload
// oracle, not a claim that this independently generated foreground is covered
// by its page evidence. Real PDF signing/evidence acceptance is a separate gate.
export const reference = JSON.parse(readFileSync(new URL(
  '../../../tests/fixtures/adaptive-watermark/expected.json', import.meta.url),'utf8'));
export const FIXED_FOREGROUND = Object.freeze({pitchY:16,stroke:9,offset:4,pattern:'stripe'});
export const bounds = Object.freeze({x:0,y:0,width:612,height:792});
export const width=1224,height=1584;
const regions=pageWatermarkRegions(4,bounds);
export const boxes=regions.map(region=>({x:region.x*bounds.width,
  y:(1-region.y-region.height)*bounds.height,width:region.width*bounds.width,height:region.height*bounds.height}));
export const sha=value=>createHash('sha256').update(value).digest('hex');

export function renderSyntheticQuadrants(seals, foreground=FIXED_FOREGROUND) {
  const symbols=seals.map(seal=>createQRedQrSymbol(seal,{errorCorrectionLevel:'H'}));
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let p=0;p<4;p++) {
    const region=regions[p],left=region.x*width,top=region.y*height;
    const spanX=region.width*width,spanY=region.height*height,n=symbols[p].modules.size;
    for(let y=Math.ceil(top);y<top+spanY;y++) for(let x=Math.ceil(left);x<left+spanX;x++) {
      if(symbols[p].modules.get(Math.floor((y+.5-top)/spanY*n),Math.floor((x+.5-left)/spanX*n))) {
        const i=(y*width+x)*4;data[i]=data[i+1]=data[i+2]=230;
      }
    }
  }
  if(foreground) {
    const {pitchY,stroke,glyphWidth=7,glyphHeight=10,pitchX=11,offset=0,pattern='glyph'}=foreground;
    // Fixed physical foreground coordinates are identical for every allocation.
    // No module, codeword, payload, or expected decoder result selects the ink.
    for(let y=165;y<738;y++) for(let x=143;x<579;x++) {
      const xx=(x-143+offset)%pitchX,yy=(y-165+offset)%pitchY;
      const ink=pattern==='stripe'?yy<stroke:xx<glyphWidth&&yy<glyphHeight&&
        (xx<stroke||yy<stroke||yy>=glyphHeight-stroke||(xx>=glyphWidth-stroke&&yy<glyphHeight*.7));
      if(ink){const i=(y*width+x)*4;data[i]=data[i+1]=data[i+2]=18;}
    }
  }
  return {data,width,height,bounds,scale:2};
}

export function frameSyntheticPage(image) {
  const margin=60,framedWidth=image.width+margin*2,framedHeight=image.height+margin*2;
  const data=new Uint8ClampedArray(framedWidth*framedHeight*4).fill(51);
  for(let i=3;i<data.length;i+=4)data[i]=255;
  for(let y=0;y<image.height;y++)data.set(image.data.subarray(y*image.width*4,(y+1)*image.width*4),
    ((y+margin)*framedWidth+margin)*4);
  // No PDF bounds or saved watermark geometry enter the full photo decoder.
  return {data,width:framedWidth,height:framedHeight};
}

export function writeReport(filename,report) {
  if(!process.env.QRED_QUADRANT_OUTPUT)return;
  const directory=resolve(process.env.QRED_QUADRANT_OUTPUT);
  mkdirSync(directory,{recursive:true});
  writeFileSync(resolve(directory,filename),JSON.stringify(report,null,2)+'\n');
}

export function writeRaster(filename,image) {
  if(!process.env.QRED_QUADRANT_OUTPUT)return;
  const directory=resolve(process.env.QRED_QUADRANT_OUTPUT);
  mkdirSync(directory,{recursive:true});
  writeFileSync(resolve(directory,filename),PNG.sync.write({width:image.width,height:image.height,data:Buffer.from(image.data)}));
}

import { expect, it } from 'vitest';
import { createQRedQrSymbol } from '../../src/qredQr.js';
import { decodeTransport, qrPayloadBytes } from '../../src/sealFormat.js';
import { verifyQRedSeals } from '../../src/qredVerifier.js';
import { scanPageAlignedImage } from '../../src/qr/pageAlignedScan.js';
import { simulatePrintPhoto } from '../../src/pdf/watermarkPreflight.js';
import { inspectPageEnvelope, quadrantAllocationCandidates, provePageSealAllocation } from './allocation.mjs';
import { reference, FIXED_FOREGROUND, boxes, bounds, sha, renderSyntheticQuadrants,
  writeReport, writeRaster } from './fixture.mjs';

function scan(image,seals,softened) {
  const input=softened?{...simulatePrintPhoto(image),bounds,scale:2}:image;
  const before=sha(input.data),started=performance.now();
  // No expected seals, contents, QR versions, allocations, or public key are
  // supplied to the production preflight decoder. PDF bounds match its normal
  // sealing interface; the independent photo test removes those bounds.
  const observed=scanPageAlignedImage(input).map(result=>result.seal);
  return {observed,count:observed.length,parts:observed.map(s=>decodeTransport(qrPayloadBytes(s)).chunk_number),
    exact:observed.length===seals.length&&observed.every(s=>seals.includes(s)),
    inputUnchanged:sha(input.data)===before,imageDigest:before,elapsedMs:Math.round(performance.now()-started)};
}
const record=result=>({...result,observed:undefined});

it('recovers the fixed asymmetric foreground by reallocating one quadrant',async()=>{
  const info=await inspectPageEnvelope(reference.seals),records=[];
  const summary={kind:'synthetic optical benchmark, not source-evidence acceptance',
    raster:{width:1224,height:1584,dpi:144,gray:230/255},
    envelopeBytes:info.envelope.length,envelopeSha256:sha(info.envelope),records};
  const search=process.env.QRED_QUADRANT_SEARCH==='1';
  const foregrounds=search
    ? [null,...[14,16,18,20].flatMap(pitchY=>[Math.floor(pitchY/2),Math.floor(pitchY/2)+1]
      .flatMap(stroke=>[0,2,4,6].map(offset=>({pitchY,stroke,offset,pattern:'stripe'}))))]
    : [null,FIXED_FOREGROUND];
  let success=null;
  for(const foreground of foregrounds) {
    const baselineImage=renderSyntheticQuadrants(info.balancedSeals,foreground);
    const clean=scan(baselineImage,info.balancedSeals,false),softened=scan(baselineImage,info.balancedSeals,true);
    const baseline={partLengths:info.equalPartLengths,
      versions:info.balancedSeals.map(seal=>createQRedQrSymbol(seal,{errorCorrectionLevel:'H'}).version),
      clean:record(clean),softened:record(softened)};
    const item={foreground,baseline,trials:[]};records.push(item);
    if(!foreground){expect(clean.exact).toBe(true);expect(softened.exact).toBe(true);continue;}
    const failedParts=[0,1,2,3].filter(part=>!clean.parts.includes(part)||!softened.parts.includes(part));
    if(!failedParts.length)continue;
    if(!search){expect(clean.parts).toEqual([1,2,3]);expect(softened.parts).toEqual([1,2,3]);}
    // Candidate generation is driven by actual failed part indexes. The helper
    // preserves geometry, H ECC, gray, every envelope byte, and all four parts.
    const candidates=await quadrantAllocationCandidates(reference.seals,{failedParts,boxes,
      ...(search?{versionSteps:[1,3,5,7],maxCandidates:4}:{})});
    for(const candidate of candidates) {
      const image=renderSyntheticQuadrants(candidate.seals,foreground);
      const recovered=scan(image,candidate.seals,false),recoveredSoft=scan(image,candidate.seals,true);
      const trial={partLengths:candidate.partLengths,payloadBytes:candidate.payloadBytes,versions:candidate.versions,
        moduleSizes:candidate.moduleSizes,clean:record(recovered),softened:record(recoveredSoft)};
      item.trials.push(trial);
      if(!recovered.exact||!recoveredSoft.exact)continue;
      const proof=await provePageSealAllocation(reference.seals,candidate.seals);
      const verified=await verifyQRedSeals(recovered.observed,reference.publicKey);
      const verifiedSoft=await verifyQRedSeals(recoveredSoft.observed,reference.publicKey);
      expect(verified).toMatchObject({status:'VALID',signature_valid:true});
      expect(verifiedSoft).toMatchObject({status:'VALID',signature_valid:true,record_id:verified.record_id});
      expect(recovered.inputUnchanged&&recoveredSoft.inputUnchanged&&clean.inputUnchanged&&softened.inputUnchanged).toBe(true);
      if(!search)expect(candidate.partLengths).toEqual([618,656,655,655]);
      success={foreground,partLengths:candidate.partLengths,versions:candidate.versions,
        verified:verified.status,recordId:verified.record_id,proof};
      writeRaster('equal.png',baselineImage);writeRaster('unequal.png',image);
      writeRaster('equal-softened.png',simulatePrintPhoto(baselineImage));
      writeRaster('unequal-softened.png',simulatePrintPhoto(image));
      break;
    }
    writeReport(search?'optical-search-report.json':'optical-report.json',{...summary,success});
    if(success)break;
  }
  writeReport(search?'optical-search-report.json':'optical-report.json',{...summary,success});
  console.log('OPTICAL_RESULT',JSON.stringify({...summary,success}));
  expect(success,'No passing bounded unequal allocation').toBeTruthy();
},240000);

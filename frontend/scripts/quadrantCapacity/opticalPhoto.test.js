import { expect, it } from 'vitest';
import { decodePhotoWithRecovery } from '../../src/qr/decodePhotoRecovery.js';
import { verifyQRedSeals } from '../../src/qredVerifier.js';
import { decodeTransport, qrPayloadBytes } from '../../src/sealFormat.js';
import { simulatePrintPhoto } from '../../src/pdf/watermarkPreflight.js';
import { inspectPageEnvelope, quadrantAllocationCandidates, provePageSealAllocation } from './allocation.mjs';
import { reference, boxes, sha, renderSyntheticQuadrants, frameSyntheticPage, writeReport } from './fixture.mjs';

// Slow end-to-end benchmark is explicit opt-in. It is self-contained and never
// depends on another test having generated a PNG, winner JSON, or report.
it.skipIf(process.env.QRED_QUADRANT_PHOTO!=='1')('compares equal and unequal photos with production signature recovery',async()=>{
  const info=await inspectPageEnvelope(reference.seals);
  const [candidate]=await quadrantAllocationCandidates(reference.seals,{failedParts:[0],boxes});
  expect(candidate.partLengths).toEqual([618,656,655,655]);
  const proof=await provePageSealAllocation(reference.seals,candidate.seals),records=[];
  for(const [allocation,seals] of [['equal',info.balancedSeals],['unequal',candidate.seals]]) {
    const rendered=renderSyntheticQuadrants(seals);
    for(const softened of [false,true]) {
      const image=frameSyntheticPage(softened?simulatePrintPhoto(rendered):rendered);
      const before=sha(image.data),stages=[],started=performance.now();
      // Normal production budget and signature recovery. The public test key
      // authenticates candidates; no expected payload, content, QR version,
      // allocation, placement, PDF bounds, or source image enters the decoder.
      const result=await decodePhotoWithRecovery(image,{returnPayload:true,publicKey:reference.publicKey,
        onStage:stage=>stages.push(stage)});
      const elapsedMs=Math.round(performance.now()-started);
      const observed=result.texts??(result.text?[result.text]:[]);
      const verified=await verifyQRedSeals(observed,reference.publicKey);
      const record={allocation,softened,elapsedMs,status:result.status,timedOut:result.timedOut??false,
        count:observed.length,parts:observed.map(seal=>decodeTransport(qrPayloadBytes(seal)).chunk_number),
        exact:observed.length===4&&observed.every(seal=>seals.includes(seal)),
        signatureValid:verified.signature_valid===true,verificationStatus:verified.status,
        inputUnchanged:sha(image.data)===before,imageDigest:before,stages};
      records.push(record);console.log('PHOTO',JSON.stringify(record));
      writeReport('optical-photo-report.json',{kind:'synthetic optical benchmark, not source-evidence acceptance',
        decoder:'decodePhotoWithRecovery',defaultBudgetMs:60000,proof,records});
      expect(record.inputUnchanged).toBe(true);
      expect(record).toMatchObject({count:4,exact:true,signatureValid:true,
        verificationStatus:'VALID',timedOut:false});
    }
  }
},270000);

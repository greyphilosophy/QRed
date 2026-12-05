import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

let active = null;

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export function writeJson(directory, name, value) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), JSON.stringify(value, null, 2) + "\n");
}

export function startOcrTrace(directory, stage) {
  mkdirSync(directory, { recursive: true });
  active = { directory, stage, workers: [], images: [], terminations: [] };
  return active;
}

export async function finishOcrTrace(trace) {
  await Promise.all(trace.terminations);
  // Artifact I/O must not consume the production reader's retry deadline.
  // Retain the small synthetic inputs in memory until recognition has stopped.
  for (const { name, png } of trace.images) writeFileSync(join(trace.directory, name), png);
  writeJson(trace.directory, `${trace.stage}-ocr.json`, trace.workers);
  if (active === trace) active = null;
}

// A pass-through observer, not an OCR substitute. Both sealing and verification
// use the installed Tesseract worker and English model. No answers, confidence
// values, segmentation or deadlines are changed by this diagnostic wrapper.
export function observeWorker(worker, startupMs) {
  const trace = active;
  if (!trace) return worker;
  const record = { parameters: [], passes: [], startupMs: Number.isFinite(startupMs) ? Math.round(startupMs) : null };
  const workerNumber = trace.workers.push(record);
  let parameters = {};
  const setParameters = worker.setParameters.bind(worker);
  worker.setParameters = async next => {
    const result = await setParameters(next);
    parameters = { ...parameters, ...next };
    record.parameters.push({ ...next });
    return result;
  };
  const recognize = worker.recognize.bind(worker);
  worker.recognize = async (input, options, output) => {
    const png = Buffer.isBuffer(input) ? input : input.toBuffer("image/png");
    const number = record.passes.length + 1;
    const name = `${trace.stage}-${workerNumber}-${String(number).padStart(2, "0")}.png`;
    trace.images.push({ name, png });
    const pass = { input: name, sha256: digest(png),
      width: png.readUInt32BE(16), height: png.readUInt32BE(20),
      parameters: { ...parameters }, options, output };
    record.passes.push(pass);
    const started = performance.now();
    try {
      const result = await recognize(input, options, output);
      pass.text = result.data.text;
      pass.confidence = result.data.confidence;
      pass.blocks = result.data.blocks;
      return result;
    } catch (error) {
      pass.error = error.message;
      throw error;
    } finally {
      pass.elapsedMs = performance.now() - started;
    }
  };
  const terminate = worker.terminate.bind(worker);
  worker.terminate = (...args) => {
    const stopped = terminate(...args);
    trace.terminations.push(stopped);
    return stopped;
  };
  return worker;
}

// The Node harness supplies one PNG buffer to both the observer and Tesseract;
// decoding a canvas twice would waste CPU without adding test coverage.
export function adaptCanvasOcrWorker(worker) {
  const recognize = worker.recognize.bind(worker);
  worker.recognize = (input, options, output) => recognize(Buffer.isBuffer(input) ? input : input.toBuffer("image/png"), options, output);
  return worker;
}

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderNotices } from "../../distributionNotices.mjs";
import { bundle } from "./bundle.mjs";
import { checkProfile, releaseRequest } from "./policy.js";

const dir = import.meta.dirname;
const read = name => readFileSync(join(dir, name), "utf8");

export async function prepareReview(out, evidence) {
  assert(process.env.QRED_REVIEW_PROFILE, "Supply a public review profile");
  const profile = checkProfile(JSON.parse(readFileSync(process.env.QRED_REVIEW_PROFILE, "utf8")));
  if (process.env.QRED_REVIEW_TEST === "1") assert.equal(profile.basis, "lab");
  assert(profile.basis === "lab" || (!evidence.dirty && evidence.provenance.toolchainSourceChecked),
    "A candidate needs a clean revision and reviewed toolchain archive");
  const key = Buffer.from(profile.releaseKey, "base64url");
  assert(key.length === 32 && key.toString("base64url") === profile.releaseKey);
  const { inputs, hash, size } = await bundle(out);
  const { commit } = evidence;
  const request = releaseRequest(profile, commit, hash, evidence.hashes.wasm);
  writeFileSync(join(out, "QRed-Release.txt"), request);
  evidence.scope = "Isolated QRed file verification review";
  evidence.application = { hash, size, inputs, profile };
  const notices = await renderNotices(resolve(dir, "../../.."), JSON.parse(read("../../reviewedDistributionNotices.json")));
  return {
    entry: join(dir, "launch.js"),
    notices: notices.toString(),
    plugin: {
      name: "review-pins",
      resolveId(id) { if (id === "qred:review") return "\0qred:review"; },
      load(id) {
        if (id === "\0qred:review") return "export const profile=" + JSON.stringify(profile) +
          ",hash=" + JSON.stringify(hash) + ",commit=" + JSON.stringify(commit) + ";";
      },
    },
    template(html) {
      const pin = Buffer.from(hash, "hex").toString("base64");
      return html.replace("'wasm-unsafe-eval'", "'sha256-" + pin + "' 'wasm-unsafe-eval'")
        .replace("worker-src blob:", "font-src blob: data:; img-src blob: data:; worker-src blob:")
        .replace("<section aria-label=", read("approval.html") + '<section aria-label=')
        .replace('<option value="receipt">QRed PDF receipt</option>', '<option value="pdf">QRed PDF and page seals</option>')
        .replace("Offline · Technical evaluation", "Offline · " + profile.basis + " · Evaluation");
    },
  };
}

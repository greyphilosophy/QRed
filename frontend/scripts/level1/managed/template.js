import { checkProfile, releaseRequest } from "./policy.js";

const utf8 = new TextEncoder();
const digest = async bytes => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const profileToken = "QRED_PUBLIC_REVIEW_PROFILE_V1";

function requireBuild(ok) {
  if (!ok) throw new Error("Untrusted template or build metadata");
}

export async function personalize(templateBytes, build, input) {
  const profile = checkProfile(input);
  requireBuild(templateBytes instanceof Uint8Array && templateBytes.length <= 16 << 20 &&
    build.hashes.template === hex(await digest(templateBytes)) &&
    build.validatedDeployment === false && build.certificateReference === 5247 && build.version === "v1.0.1" &&
    build.caller === "main.go verifyonly.go" && build.scope === "Isolated QRed file verification review" &&
    (profile.basis === "lab" || (build.dirty === false && build.provenance.toolchainSourceChecked === true)));
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(templateBytes);
  const start = /<script\x3e/, end = /<\/script\x3e/;
  for (const token of [profileToken, "__CSP__", "__BASIS__", start, end]) {
    requireBuild(source.split(token).length === 2);
  }
  const html = source.replace(profileToken, btoa(JSON.stringify(profile))).replace("__BASIS__", profile.basis);
  const script = html.split(start)[1].split(end)[0];
  const hash = await digest(utf8.encode(script));
  const launcher = utf8.encode(html.replace("__CSP__", btoa(String.fromCharCode(...hash))));
  const request = utf8.encode(releaseRequest(profile, build.commit, build.application.hash, build.hashes.wasm));
  const metadata = { ...build, application: { ...build.application, profile },
    hashes: { ...build.hashes, script: hex(hash), html: hex(await digest(launcher)) } };
  return { launcher, request, metadata };
}

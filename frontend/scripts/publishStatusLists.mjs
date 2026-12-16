import { setTimeout as sleep } from "node:timers/promises";
import { parseJson } from "../src/parseJson.js";
import { isWebMethod } from "../src/registry/identifiers.js";
import { checkSource, listLimit, mirrorKey, mirrorOrigin, publishAudience, validPath } from "../src/registry/statusSources.js";
import mirrors from "../src/registry/statusMirrors.json" with { type: "json" };
import { fingerprint, readBounded } from "../src/registry/transport.js";
import { listId } from "../src/vc/statusEntries.js";
import { authenticateStatusList, checkUpdate } from "../src/vc/statusList.js";

const options = { redirect: "error", credentials: "omit", cache: "no-store" };

export function publicDeadline(headers, received) {
  const directives = (headers.get("cache-control") || "").toLowerCase().split(",").map(item => item.trim());
  const age = headers.get("age") ?? "0";
  const date = headers.has("date") ? Date.parse(headers.get("date")) : received;
  if (!directives.includes("public") || directives.some(item => /^(private|no-store|no-cache)\b/.test(item)) ||
      headers.get("vary")?.includes("*") || !/^\d+$/.test(age) || !Number.isFinite(date)) throw Error();
  const limits = [];
  for (const name of ["max-age", "s-maxage"]) {
    const values = directives.filter(item => item.split("=")[0].trim() === name);
    if (!values.length) continue;
    if (values.length > 1 || !/^[a-z-]+=[1-9]\d*$/.test(values[0])) throw Error();
    limits.push(Number(values[0].split("=")[1]));
  }
  const until = Math.min(received - Number(age) * 1000, date) + Math.min(...limits) * 1000;
  if (!Number.isSafeInteger(until) || until <= received) throw Error();
  return until;
}

async function verifyBytes(bytes, source) {
  const list = await authenticateStatusList(parseJson(bytes), source.publicKeyMultibase);
  checkSource(list, source);
  return list;
}

export async function downloadList(source) {
  const { verificationMethod, didDocument } = source.publish;
  if (!validPath(source.path) || !isWebMethod(verificationMethod) ||
      verificationMethod.split("#")[0] !== source.issuer) throw Error();
  const parts = source.issuer.slice(8).split(":");
  if (parts.length === 1) parts.push(".well-known");
  if (didDocument !== "https://" + parts.join("/") + "/did.json") throw Error();
  const settings = { ...options, signal: AbortSignal.timeout(60000) };
  const did = parseJson(await readBounded(await fetch(didDocument, settings), 65536));
  const methods = did.verificationMethod.filter(method => method.id === verificationMethod);
  if (did.id !== source.issuer || methods.length !== 1 || methods[0].controller !== source.issuer ||
      methods[0].type !== "Multikey" || methods[0].publicKeyMultibase !== source.publicKeyMultibase ||
      !Array.isArray(did.assertionMethod) || !did.assertionMethod.includes(verificationMethod)) throw Error();
  const response = await fetch(listId(source.id), settings);
  const received = Date.now();
  const bytes = await readBounded(response, listLimit);
  const list = await verifyBytes(bytes, source);
  checkUpdate(null, list, Date.now());
  const expires = Math.min(publicDeadline(response.headers, received), list.deadline);
  if (expires <= Date.now() + 61000) throw Error();
  return { bytes, list, expires };
}

async function previousList(source, wait) {
  const end = Date.now() + (wait ? 600000 : 0);
  for (;;) {
    const res = await fetch(mirrorOrigin + source.path, { ...options, signal: AbortSignal.timeout(15000) });
    if (res.headers.get("X-QRed-Mirror") === "1") {
      if (res.status === 204) return null;
      if (res.status === 200) return verifyBytes(await readBounded(res, listLimit), source);
    }
    await res.body?.cancel();
    if (Date.now() >= end) throw Error();
    await sleep(20000);
  }
}

export async function publishList(source, env, stage = () => {}) {
  stage("read current mirror");
  const previous = await previousList(source, env.GITHUB_EVENT_NAME === "push");
  stage("verify public source");
  const { bytes, list, expires } = await downloadList(source);
  checkUpdate(previous, list, Date.now());
  stage("request workflow identity");
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", publishAudience(await mirrorKey(source), await fingerprint(bytes), list.issued, expires));
  const signal = AbortSignal.timeout(30000);
  const identity = await fetch(url, { ...options, signal,
    headers: { Authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
  const { value } = parseJson(await readBounded(identity, 32768));
  if (!value) throw Error();
  stage("upload signed list");
  const res = await fetch(mirrorOrigin + source.path, { ...options, signal, method: "PUT", body: bytes,
    headers: { Authorization: "Bearer " + value, "Content-Type": "application/json",
      "X-QRed-Issued": String(list.issued), "X-QRed-Expires": String(expires) } });
  if (res.status !== 204 || res.headers.get("X-QRed-Mirror") !== "1") {
    stage("upload response HTTP " + res.status);
    throw Error();
  }
}

if (import.meta.main) {
  const publish = process.argv.includes("--publish");
  const sources = mirrors.filter(source => source.publish);
  if (!sources.length || new Set(mirrors.map(item => item.path)).size !== mirrors.length) throw Error("Check status sources");
  for (const source of sources) {
    let stage = "verify public source";
    try {
      if (publish) await publishList(source, process.env, value => { stage = value; });
      else await downloadList(source);
      console.log(publish ? "Published" : "Verified", source.path);
    } catch {
      console.error("Status update failed for", source.path, "at stage", stage);
      process.exitCode = 1;
    }
  }
}

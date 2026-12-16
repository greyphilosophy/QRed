import { parseJson } from "../parseJson.js";
import { readBounded } from "../registry/transport.js";
import { domainName } from "../registry/identifiers.js";

const MAX_BYTES = 128 * 1024;
const TIMEOUT = 10000;

export function lookupHost(url) {
  if (!URL.canParse(url)) return null;
  const target = new URL(url), host = target.hostname;
  if (target.protocol !== "https:" || target.href !== url || target.username || target.password ||
      target.port || target.search || target.hash || !domainName(host) ||
      /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa|onion|invalid|alt)$/.test(host)) return null;
  return host;
}

export function readKeyDocument(url, signal, select) {
  return readPublicRecord(url, signal, (bytes, headers) => select(parseJson(bytes), headers));
}

export async function readPublicRecord(url, signal, select) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw Error("Lookup cancelled");
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, TIMEOUT);
  try {
    const response = await fetch(url, {
      mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", redirect: "error", signal: controller.signal,
    });
    const body = await readBounded(response, MAX_BYTES);
    const keys = await select(body, response.headers);
    if (controller.signal.aborted) throw Error("Lookup cancelled");
    return keys;
  } catch {
    throw Error("Could not read the issuer's public keys.");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

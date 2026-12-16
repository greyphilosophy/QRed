import { verifiedStatusCache } from "../registry/statusCache.js";
import { evaluateStatus } from "./statusEntries.js";

export async function withStatus(result, entries) {
  if (!entries.length) return { ...result, status: "unavailable" };
  const { lists } = await verifiedStatusCache();
  const signed = { ...result, statusEntries: entries };
  const evidence = evaluateStatus(signed, lists, Date.now());
  return { ...signed, status: evidence };
}

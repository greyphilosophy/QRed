export const workerName = "qred-restricted";
export function selectProfile(setting, query, worker = false) {
  const values = new URLSearchParams(query).getAll("crypto");
  if (setting !== undefined && setting !== "standard" && setting !== "restricted") return "blocked";
  if (values.length && (values.length !== 1 || values[0] !== "restricted")) return "blocked";
  return worker || setting === "restricted" || values.length ? "restricted" : "standard";
}

export const locked = import.meta.env?.VITE_QRED_CRYPTO_PROFILE === "restricted";
export const profile = selectProfile(import.meta.env?.VITE_QRED_CRYPTO_PROFILE, globalThis.location?.search,
  typeof document === "undefined" && globalThis.name === workerName);
export const restricted = profile !== "standard";

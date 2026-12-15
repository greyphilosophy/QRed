const setting = import.meta.env?.VITE_QRED_CRYPTO_PROFILE;
const worker = typeof document === "undefined" ? globalThis.name : "";
const verifyWorker = "qred-verify", restrictedWorker = "qred-restricted";

export function selectProfile(setting, query, worker = false) {
  const values = new URLSearchParams(query).getAll("crypto");
  const request = values[0];
  if (setting !== undefined && !["standard", "restricted", "verify"].includes(setting)) return "blocked";
  if (values.length && (values.length !== 1 || !["restricted", "verify"].includes(request))) return "blocked";
  const fromWorker = worker === verifyWorker ? "verify" : worker === true || worker === restrictedWorker ? "restricted" : null;
  const lock = setting === "restricted" || setting === "verify" ? setting : null;
  const choices = [lock, fromWorker, request].filter(Boolean);
  if (new Set(choices).size > 1) return "blocked";
  return choices[0] || "standard";
}

export const locked = setting === "restricted" || setting === "verify";
export const profile = selectProfile(setting, globalThis.location?.search, worker);
export const verificationOnly = profile === "verify";
export const publicModule = profile === "standard" || verificationOnly;
export const workerName = verificationOnly ? verifyWorker : restrictedWorker;
export const restricted = profile !== "standard";

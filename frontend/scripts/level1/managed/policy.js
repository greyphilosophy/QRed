const profiles = {
  Chrome: [150, "Windows", "11", "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4"],
  Edge: [148, "Windows", "11", "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4"],
  Firefox: [152, "Windows", "11", "Lenovo ThinkPad L13 Gen 2 / Intel Core i3-1115G4"],
  Safari: [26, "macOS", "26", "MacBook Air (M2, 2022)"],
};
const fields = ["basis", "browser", "major", "system", "systemVersion", "hardware", "review",
  "releaseKey", "sequence", "issued", "expires"];
const bounded = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._()+,/-]{0,119}$/.test(value);
const integer = n => Number.isSafeInteger(n) && n > 0;

export function checkProfile(profile) {
  const { browser, major, system, systemVersion, hardware, basis, review, sequence, issued, expires, releaseKey } = profile;
  if (Object.keys(profile).length !== fields.length || !fields.every(name => Object.hasOwn(profile, name)) ||
      !["lab", "table3-candidate", "port-candidate"].includes(basis) ||
      typeof browser !== "string" || !Object.hasOwn(profiles, browser) || !integer(major) || !["Windows", "macOS", "Linux", "Android"].includes(system) ||
      ![systemVersion, hardware, review].every(bounded) || !integer(sequence) ||
      !integer(issued) || !integer(expires) || issued >= expires || expires > 8640000000000000 ||
      typeof releaseKey !== "string" || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(releaseKey)) throw new Error("Invalid review profile");
  if (basis === "table3-candidate") {
    const supplied = [major, system, systemVersion, hardware];
    if (profiles[browser].some((field, i) => field !== supplied[i])) throw new Error("Unlisted configuration");
  }
  return Object.fromEntries(fields.map(key => [key, profile[key]]));
}

export function releaseRequest(profile, commit, hash, wasm) {
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit) ||
      ![hash, wasm].every(value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))) {
    throw new Error("Missing artifact identity");
  }
  return "QRed public verification review v1\n" + JSON.stringify({
    scope: "evaluation-only", module: "5247-v1.0.1", commit, hash, wasm, profile: checkProfile(profile),
  }) + "\n";
}

export function matchBrowser(profile, userAgent, now) {
  if (profile.basis !== "lab" && /Headless/.test(userAgent)) return false;
  if (!integer(now) || now < profile.issued || now >= profile.expires) return false;
  if (/\b(?:OPR|SamsungBrowser|CriOS|FxiOS|EdgiOS|EdgA|wv)\b/.test(userAgent)) return false;
  const system = /Android/.test(userAgent) ? "Android" : /Windows NT/.test(userAgent) ? "Windows" :
    /Macintosh/.test(userAgent) ? "macOS" : /Linux/.test(userAgent) ? "Linux" : "";
  const patterns = { Edge: /\bEdg\/(\d+)\b/, Firefox: /\bFirefox\/(\d+)\b/,
    Chrome: /\b(?:HeadlessChrome|Chrome)\/(\d+)\b/, Safari: /\bVersion\/(\d+)\b.*\bSafari\// };
  const browser = Object.keys(patterns).find(key => patterns[key].test(userAgent));
  return !!browser && system === profile.system && browser === profile.browser &&
    Number(userAgent.match(patterns[browser])[1]) === profile.major;
}

export function table3Candidate(agent) {
  for (const [browser, [major, system, systemVersion, hardware]] of Object.entries(profiles)) {
    if (matchBrowser({ browser, major, system, issued: 1, expires: 2 }, agent, 1)) {
      return { browser, major, system, systemVersion, hardware };
    }
  }
  return null;
}

export function parseRequest(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 4096) throw new Error("Invalid request size");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const data = JSON.parse(text.split("\n")[1]);
  const canonical = releaseRequest(data.profile, data.commit, data.hash, data.wasm);
  if (text !== canonical) throw new Error("Noncanonical approval");
  return data;
}

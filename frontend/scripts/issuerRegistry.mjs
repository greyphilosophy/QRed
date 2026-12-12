import { createHash, createPrivateKey, createPublicKey, ECDH, generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { decode as fromBase58 } from "base58-universal";
import { CompactSign } from "jose";
import { authenticateRegistry, freshness, MAX_BYTES, PQ_ALGORITHM, registryAlgorithm, signatureSize, validateConfig, validateIssuer, validateSnapshot } from "../src/registry/protocol.js";

const usage = `Usage: node scripts/issuerRegistry.mjs
  keygen KEY.pem KID [ML-DSA-65|ES256] (default ML-DSA-65, prints the public pin)
  init DIR AUTHORITY PIN.json [FIRST_VERSION]
  authority DIR PIN.json
  add|update DIR ISSUER.json
  rotate DIR ID OLD_KEY_ID NEW_KEY.json
  review DIR ID
  approve DIR ID REVIEW_DIGEST
  suspend|revoke DIR ID
  validate DIR
  sign DIR KEY.pem
  export DIR NEW_FILE.jws
  audit DIR [VERSION]`;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const date = ms => new Date(ms).toISOString();
function check(ok, message = usage) {
  if (!ok) throw new Error(message);
}

function outsideProject(path) {
  const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
  check(path !== root && !path.startsWith(root + sep), "Keep private data outside QRed");
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    check(!existsSync(join(dir, ".git")), "Keep private data outside Git");
  }
  return path;
}

function privatePath(file) {
  const path = outsideProject(realpathSync(file));
  const info = statSync(path);
  check(process.platform === "win32" || !(info.mode & 0o077), "Restrict private permissions to owner only");
  return path;
}

function destination(file) {
  const path = resolve(file);
  return outsideProject(join(realpathSync(dirname(path)), basename(path)));
}

function readJson(file) {
  const data = readFileSync(file, "utf8");
  try { return JSON.parse(data); }
  catch { throw new Error("Invalid JSON"); }
}

function checkPin(authority, minimumVersion, pin) {
  validateConfig({ authority, minimumVersion, anchors: [pin] });
  const key = createPublicKey({ key: pin.jwk, format: "jwk" });
  check(isDeepStrictEqual(key.export({ format: "jwk" }), pin.jwk), "Invalid authority public key");
}

function keygen(file, kid, algorithm = PQ_ALGORITHM) {
  check([PQ_ALGORITHM, "ES256"].includes(algorithm), "Unsupported registry signing algorithm");
  const { privateKey, publicKey } = algorithm === PQ_ALGORITHM ? generateKeyPairSync("ml-dsa-65") :
    generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pin = { kid, jwk: publicKey.export({ format: "jwk" }) };
  checkPin("example", 1, pin);
  writeFileSync(destination(file), privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600, flag: "wx", flush: true });
  return pin;
}

function header(pin) {
  return { alg: registryAlgorithm(pin), typ: "qred-issuer-registry+jws", kid: pin.kid };
}

function publicIssuers({ approved, retiredAt }) {
  const issuers = [...approved.values()];
  const excluded = new Set();
  const records = issuers.map(issuer => ({
    ...issuer,
    keys: issuer.keys.map(({ id, publicKeyMultibase, effectiveAt, expiresAt, state }) => {
      const cutoff = retiredAt.get(issuer.id)?.get(id);
      if (cutoff < Date.parse(expiresAt)) expiresAt = date(cutoff);
      if (state === "revoked" || Date.parse(expiresAt) <= Date.parse(effectiveAt)) excluded.add(publicKeyMultibase);
      return { id, publicKeyMultibase, effectiveAt, expiresAt };
    }),
  }));
  for (const { keys } of records) {
    for (const key of keys) {
      if (excluded.has(key.publicKeyMultibase)) key.expiresAt = key.effectiveAt;
    }
  }
  return records;
}

function candidate(state, now, schema = 3) {
  const { authority, version, approved } = state;
  check(!state.last || Date.parse(state.last.issuedAt) <= now, "Clock predates the last signed version");
  check(schema >= (state.last?.schema ?? 1), "Registry schema downgrade");
  const legacyDates = schema === 1 ?
    { refreshAfter: date(now + 86400000), expiresAt: date(now + 7 * 86400000) } : {};
  const snapshot = { schema, authority, version: version + 1, issuedAt: date(now),
    ...legacyDates, issuers: schema === 3 ? publicIssuers(state) : [...approved.values()] };
  validateSnapshot(snapshot);
  const encoded = value => Math.ceil(Buffer.byteLength(JSON.stringify(value)) * 4 / 3);
  const pin = state.pins.at(-1);
  check(encoded(header(pin)) + encoded(snapshot) + 2 + Math.ceil(signatureSize(pin) * 4 / 3) <= MAX_BYTES,
    "Snapshot exceeds the compact JWS size limit");
  return snapshot;
}

function checkHistory(previous, replacement) {
  check(previous.state !== "revoked", "Revoked issuer cannot be reinstated");
  for (const old of previous.keys) {
    const key = replacement.keys.find(entry => entry.id === old.id);
    check(key && key.publicKeyMultibase === old.publicKeyMultibase && key.effectiveAt === old.effectiveAt &&
      Date.parse(key.expiresAt) <= Date.parse(old.expiresAt), "Preserve historical key material and dates");
    if (old.state === "revoked") {
      check(key.state === "revoked" || Date.parse(key.expiresAt) === Date.parse(key.effectiveAt),
        "Preserve historical key revocation");
    }
    check(old.state !== "retired" || key.state !== "active", "Preserve historical key retirement");
  }
}

async function apply(state, event) {
  const { action, issuer, id, at, pin } = event;
  const { approved, pending } = state;
  switch (action) {
    case "init":
      check(!state.authority, "Already initialized");
      state.authority = event.authority;
      state.version = event.firstVersion - 1;
      break;
    case "authority":
      check(!state.pins.some(p => p.kid === pin.kid || isDeepStrictEqual(p.jwk, pin.jwk)),
        "Use a fresh authority key and key ID");
      break;
    case "add":
    case "update":
    case "rotate":
      validateIssuer(issuer, "admin");
      for (const key of issuer.keys) {
        ECDH.convertKey(fromBase58(key.publicKeyMultibase.slice(1)).slice(2), "prime256v1");
      }
      check(approved.has(issuer.id) === (action !== "add"), "Use add for new issuers and update for existing ones");
      if (action !== "add") checkHistory(approved.get(issuer.id), issuer);
      pending.set(issuer.id, issuer);
      return;
    case "approve":
      check(pending.has(id) && digest(pending.get(id)) === event.digest, "Review the current proposal before approving");
      approved.set(id, pending.get(id));
      if (!state.retiredAt.has(id)) state.retiredAt.set(id, new Map());
      for (const key of approved.get(id).keys) {
        const times = state.retiredAt.get(id);
        if (key.state === "retired" && !times.has(key.id)) times.set(key.id, Date.parse(at));
      }
      candidate(state, Date.parse(at));
      pending.delete(id);
      break;
    case "suspend":
    case "revoke":
      check(approved.has(id) && approved.get(id).state !== "revoked", "No such non-revoked issuer");
      approved.set(id, { ...approved.get(id), state: action === "suspend" ? "suspended" : "revoked" });
      pending.delete(id);
      break;
    case "sign": {
      const config = { authority: state.authority, minimumVersion: state.version + 1, anchors: [state.pins.at(-1)] };
      const snapshot = await authenticateRegistry(event.jws, config, Date.parse(at));
      check(isDeepStrictEqual(snapshot, candidate(state, Date.parse(at), snapshot.schema)), "Snapshot differs from approved journal");
      state.version = snapshot.version;
      state.latest = event.jws;
      state.last = snapshot;
      if (snapshot.version === state.requested) state.historical = snapshot;
      return;
    }
    default: throw new Error("Unknown journal action");
  }
  if (action === "init" || action === "authority") {
    checkPin(state.authority, state.version + 1, pin);
    if (action === "authority" && registryAlgorithm(state.pins.at(-1)) === PQ_ALGORITHM) {
      check(registryAlgorithm(pin) === PQ_ALGORITHM, "Registry signing algorithm downgrade");
    }
    state.pins.push(pin);
    if (action === "authority") candidate(state, Date.parse(at));
  }
  state.latest = null;
}

async function readJournal(dir, requested) {
  const state = { approved: new Map(), pending: new Map(), retiredAt: new Map(), pins: [], events: [], requested, head: null };
  for (const name of readdirSync(dir).filter(n => n.endsWith(".json")).sort()) {
    const { event, hash } = readJson(join(dir, name));
    check(name === eventName(state) && event.previous === state.head && hash === digest(event),
      "Journal gap or checksum mismatch");
    await apply(state, event);
    const { jws, ...summary } = event;
    state.events.push({ ...summary, hash, ...(jws && { version: state.version }) });
    state.head = hash;
  }
  return state;
}

function eventName(state) {
  return String(state.events.length + 1).padStart(10, "0") + ".json";
}

function append(dir, state, event) {
  const hash = digest(event);
  const temp = join(dir, randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify({ event, hash }), { mode: 0o600, flag: "wx", flush: true });
  try { linkSync(temp, join(dir, eventName(state))); }
  finally { unlinkSync(temp); }
  return { action: event.action, head: hash, version: state.version };
}

function rotation(approved, id, oldId, file, now) {
  const issuer = structuredClone(approved.get(id));
  const old = issuer?.keys.find(key => key.id === oldId);
  const next = readJson(file);
  check(old && (!old.state || old.state === "active") && Date.parse(old.effectiveAt) < now &&
    Date.parse(old.effectiveAt) < Date.parse(old.expiresAt) && (next.state ?? "active") === "active" && Date.parse(next.effectiveAt) <= now &&
    now < Date.parse(next.expiresAt), "Rotate an active key to a currently effective active key");
  if (old.state) old.state = "retired";
  if (now < Date.parse(old.expiresAt)) old.expiresAt = date(now);
  issuer.keys.push(next);
  return issuer;
}

export async function administer(action, path, ...args) {
  const [a, b, c] = args;
  const arity = new Map(Object.entries({ keygen: [1, 2], init: [2, 3], authority: [1], add: [1], update: [1],
    rotate: [3], review: [1], approve: [2], suspend: [1], revoke: [1], validate: [0], sign: [1], export: [1], audit: [0, 1] }));
  check(path && arity.get(action)?.includes(args.length));
  if (action === "keygen") return keygen(path, a, b);
  const init = action === "init";
  const dir = init ? destination(path) : privatePath(path);
  const state = init ? { head: null, pins: [], events: [] } : await readJournal(dir, action === "audit" ? Number(a) : undefined);
  check(init || state.authority, "Initialize a registry first");
  const now = Date.now();
  const event = { previous: state.head, at: date(now), actor: userInfo().username, action };
  switch (action) {
    case "init":
      Object.assign(event, { authority: a, pin: readJson(b), firstVersion: Number(c ?? 1) });
      break;
    case "authority":
      event.pin = readJson(a);
      break;
    case "add":
    case "update":
      event.issuer = readJson(a);
      break;
    case "rotate":
      event.issuer = rotation(state.approved, a, b, c, now);
      break;
    case "review": {
      const proposal = state.pending.get(a);
      check(proposal, "No pending proposal for this issuer");
      return { current: state.approved.get(a) ?? null, proposal, digest: digest(proposal) };
    }
    case "approve":
      event.digest = b;
      event.id = a;
      break;
    case "suspend":
    case "revoke":
      event.id = a;
      break;
    case "sign": {
      const key = createPrivateKey(readFileSync(privatePath(a)));
      const pin = state.pins.at(-1);
      check(isDeepStrictEqual(createPublicKey(key).export({ format: "jwk" }), pin.jwk), "Wrong authority signing key");
      const bytes = new TextEncoder().encode(JSON.stringify(candidate(state, now)));
      event.jws = await new CompactSign(bytes)
        .setProtectedHeader(header(pin)).sign(key);
      break;
    }
    case "validate":
      return { candidate: candidate(state, now), pending: [...state.pending.keys()], head: state.head };
    case "export":
      check(state.latest && (state.last.schema >= 2 ? Date.parse(state.last.issuedAt) <= now :
        freshness(state.last, now) === "current"),
        "Sign a fresh snapshot of all approved changes before export");
      check(a.endsWith(".jws"));
      writeFileSync(a, state.latest, { flag: "wx", flush: true });
      return { version: state.version, head: state.head };
    case "audit":
      if (!a) return { events: state.events, head: state.head };
      check(state.historical, "No such signed version");
      return state.historical;
  }
  await apply(state, event);
  if (init) mkdirSync(dir, { mode: 0o700 });
  return append(dir, state, event);
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await administer(...process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

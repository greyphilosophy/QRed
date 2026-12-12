import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const json = path => JSON.parse(read(path));
const retired = ["test_harness_decode.mjs", "test_harness_verify.mjs"];
const self = "tools/ci/test_toolchain_config.test.mjs";

function assertManifestLock(manifest, lock, label) {
  const top = lock.packages[""];
  assert.ok(top, label + " lock has no root package");
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    assert.deepEqual(top[field] ?? {}, manifest[field] ?? {}, label + " " + field + " drift");
    for (const name of Object.keys(manifest[field] ?? {})) {
      assert.ok(lock.packages["node_modules/" + name], label + " missing locked dependency " + name);
    }
  }
}

function assertConfigParity(a, b) {
  // File-relative paths are intentionally different. The effective targets must match.
  assert.equal(posix.normalize(a.main), posix.normalize(posix.join("frontend", b.main)), "Worker entry drift");
  assert.equal(posix.normalize(a.assets.directory), posix.normalize(posix.join("frontend", b.assets.directory)), "Asset directory drift");
  assert.equal(posix.normalize(a.$schema), posix.normalize(posix.join("frontend", b.$schema)), "Schema path drift");
  assert.equal(a.build, undefined, "Root build is provided by the npm shim");
  assert.deepEqual(b.build, { command: "npm run build:worker" }, "Frontend build command drift");

  const { main: _am, assets: aa, vars: av, $schema: _as, build: _ab, ...sharedA } = a;
  const { main: _bm, assets: ba, vars: bv, $schema: _bs, build: _bb, ...sharedB } = b;
  assert.deepEqual(sharedA, sharedB, "Shared deployment configuration drift");
  const { directory: _ad, ...assetsA } = aa;
  const { directory: _bd, ...assetsB } = ba;
  assert.deepEqual(assetsA, assetsB, "Shared asset configuration drift");

  // Do not print values if a secret is mistakenly added to the public vars.
  for (const key of [...Object.keys(av), ...Object.keys(bv)]) {
    assert.ok(!/SECRET|PRIVATE_KEY|PASSWORD|ACCESS_TOKEN|REFRESH_TOKEN/i.test(key), "Secret-like setting in public Wrangler vars: " + key);
  }
  const { QRED_API_ORIGIN: apiOrigin, ...commonB } = bv;
  assert.ok(apiOrigin === undefined || apiOrigin === "", "Frontend-only API-origin override must remain empty");
  assert.deepEqual(Object.keys(av).sort(), Object.keys(commonB).sort(), "Wrangler variable names differ");
  for (const key of Object.keys(av)) assert.ok(av[key] === commonB[key], "Wrangler variable differs: " + key);
}

test("repository runtimes are pinned and normal CI uses those same files", () => {
  const node = read(".node-version").trim(), python = read(".python-version").trim();
  assert.match(node, /^24\.\d+\.\d+$/);
  assert.match(python, /^3\.12\.\d+$/);
  for (const path of [".github/workflows/ci.yml", ".github/workflows/deployed-site-smoke.yml", ".github/workflows/dependency-audit.yml", ".github/workflows/npm-license-evidence.yml", ".github/workflows/python-dependency-audit.yml"]) {
    const yaml = read(path);
    const setupNode = [...yaml.matchAll(/uses: actions\/setup-node@/g)].length;
    if (path.endsWith("/python-dependency-audit.yml")) assert.ok([...yaml.matchAll(/uses: actions\/setup-python@/g)].length > 0, path);
    else assert.ok(setupNode > 0, path);
    assert.equal([...yaml.matchAll(/node-version-file: "\.node-version"/g)].length, setupNode, path);
    const setupPython = [...yaml.matchAll(/uses: actions\/setup-python@/g)].length;
    assert.equal([...yaml.matchAll(/python-version-file: "\.python-version"/g)].length, setupPython, path);
  }
  const requirements = read("requirements.txt").split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  assert.ok(requirements.length >= 5);
  for (const line of requirements) assert.match(line, /^[\w.-]+==[\w.+-]+$/, "Unpinned Python requirement");
  assert.equal(new Set(requirements.map(line => line.split("==")[0].toLowerCase())).size, requirements.length);
});

test("advisory and license workflows cover relevant changes on PRs and main", () => {
  const expected = {
    "dependency-audit.yml": ["package.json", "package-lock.json", "frontend/package.json", "frontend/package-lock.json", "frontend/vite.config.js", "tools/ci/npm-audit-report.mjs", ".node-version"],
    "python-dependency-audit.yml": ["requirements.txt", ".python-version"],
    "npm-license-evidence.yml": ["frontend/package.json", "frontend/package-lock.json", "tools/ci/npm-license-evidence.mjs", ".node-version"],
  };
  for (const [file, paths] of Object.entries(expected)) {
    const workflow = ".github/workflows/" + file;
    const yaml = read(workflow);
    // These workflows use simple two-space event blocks and quoted path filters.
    const events = yaml.split(/\r?\n(?= {2}\S)/);
    const pr = events.find(block => block.startsWith("  pull_request:\n"));
    const push = events.find(block => block.startsWith("  push:\n"));
    assert.ok(pr && push, file + " missing PR or push event");
    assert.match(push, /^    branches: \[main\]$/m, file + " push branch drift");
    const filters = block => [...block.matchAll(/^      - '([^']+)'$/gm)].map(match => match[1]).sort();
    const required = [...paths, workflow].sort();
    assert.deepEqual(filters(pr), required, file + " PR paths drift");
    assert.deepEqual(filters(push), required, file + " push paths drift");
  }
});

test("npm manifest and lock agree; direct build and patched packages are explicit", () => {
  assertManifestLock(json("package.json"), json("package-lock.json"), "Root");
  const manifest = json("frontend/package.json"), lock = json("frontend/package-lock.json");
  assertManifestLock(manifest, lock, "Frontend");
  assert.equal(manifest.devDependencies.esbuild, lock.packages["node_modules/esbuild"].version);
  for (const name of ["jsqr", "tesseract.js"]) {
    const version = lock.packages["node_modules/" + name].version;
    assert.equal(manifest.dependencies[name], version);
    assert.ok(existsSync(join(root, "frontend/patches/" + name + "+" + version + ".patch")), "Missing dependency patch: " + name);
  }
  assert.match(manifest.scripts.postinstall, /patch-package --error-on-fail/);
  assert.doesNotMatch(manifest.scripts["test:ci"], /--passWithNoTests/);
});

test("both Wrangler entry points keep shared deployment settings synchronized", () => {
  // Current .jsonc files intentionally use strict JSON to avoid parser dependencies.
  assertConfigParity(json("wrangler.jsonc"), json("frontend/wrangler.jsonc"));
});

test("negative controls reject dependency and deployment drift", () => {
  const lock = json("package-lock.json");
  lock.packages[""].dependencies.unexpected = "1.0.0";
  assert.throws(() => assertManifestLock(json("package.json"), lock, "Root"), /drift/);
  const a = json("wrangler.jsonc"), b = json("frontend/wrangler.jsonc");
  b.vars.QRED_ORIGIN = "https://wrong.invalid";
  assert.throws(() => assertConfigParity(a, b), /variable differs/);
  const secret = json("frontend/wrangler.jsonc");
  secret.vars.TEST_PRIVATE_KEY = "synthetic";
  assert.throws(() => assertConfigParity(a, secret), /Secret-like setting/);
});

test("common private key exports and local secret files are ignored, public keys are not", () => {
  const ignored = path => {
    const result = spawnSync("git", ["check-ignore", "--no-index", "--quiet", "--", path], { cwd: root });
    if (result.error) throw result.error;
    assert.ok([0, 1].includes(result.status), "git check-ignore failed");
    return result.status === 0;
  };
  for (const path of [".env.local", "frontend/.env.production", ".dev.vars.local", "issuer.private-key.txt", "qred-ed25519-private-key.txt", "downloads/qred-ed25519-private-key (1).txt",
    "qred-ml-dsa-44-private-key.txt", "downloads/qred-ml-dsa-44-private-key (1).txt",
    "qred-ml-dsa-65-private-key.txt", "downloads/qred-ml-dsa-65-private-key (1).txt"]) {
    assert.ok(ignored(path), "Sensitive filename not ignored: " + path);
  }
  for (const path of [".env.example", "qred-ed25519-public-key.txt", "qred-ml-dsa-44-public-key.txt", "qred-ml-dsa-65-public-key.txt"]) assert.ok(!ignored(path), "Public example unexpectedly ignored: " + path);
});

test("retired v1 substitution templates have no literal tracked callers", () => {
  for (const file of retired) assert.ok(!existsSync(join(root, "tests", file)), "Retired template still present");
  const result = spawnSync("git", ["grep", "-l", "-F", ...retired.flatMap(file => ["-e", file]), "--", ".", ":!" + self], { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  assert.ok([0, 1].includes(result.status), "git grep failed");
  assert.equal(result.status, 1, "Retired template names remain in: " + result.stdout.trim());
});

test("tracked Node-only repository tools parse without executing them", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--", "tools/"], { cwd: root, encoding: "utf8" }).split("\0")
    .filter(path => /\.(?:mjs|cjs)$/.test(path) && existsSync(join(root, path)));
  assert.ok(files.length > 0);
  for (const path of files) {
    const result = spawnSync(process.execPath, ["--check", path], { cwd: root, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, "Syntax error in " + path + "\n" + result.stderr);
  }
});

test("standalone Vite scripts use the supported runner rather than a removed transitive CLI", () => {
  const result = spawnSync("git", ["grep", "-l", "-F", "-e", "node_modules/vite-node/", "-e", "node_modules/.bin/vite-node",
    "--", ".github", "frontend/scripts", "tools", "tests", ":!" + self, ":!*.md"], { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  assert.ok([0, 1].includes(result.status), "git grep failed");
  assert.equal(result.status, 1, "Retired runner references: " + result.stdout.trim());
  assert.ok(existsSync(join(root, "frontend/scripts/runViteScript.mjs")));
  assert.match(read(".github/workflows/ci.yml"), /node scripts\/runViteScript\.mjs scripts\/prepareWatermarkPrintPack\.mjs/);
});

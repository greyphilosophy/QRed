import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
  for (const path of [".github/workflows/ci.yml", ".github/workflows/ci-timing.yml", ".github/workflows/deployed-site-smoke.yml", ".github/workflows/dependency-audit.yml", ".github/workflows/npm-license-evidence.yml", ".github/workflows/python-dependency-audit.yml"]) {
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

test("offline signing, verification, downloads and recipient instructions cover the same files", () => {
  const workflow = read(".github/workflows/ci.yml");
  const [build, signing] = workflow.split("\n  sign-offline-release:\n");
  assert.match(build, /run: node frontend\/scripts\/offlineRelease\.mjs/);
  assert.match(build, /path: test-artifacts\/offline-release\/qred-sbom\.cdx\.json/);
  assert.doesNotMatch(signing, /actions\/checkout|npm (?:ci|run)/);
  const expected = ["qred-offline.tar.gz", "qred-registries.tar.gz", "qred-registry.json", "qred-sbom.cdx.json"];
  const paths = block => [...block.matchAll(/^ +release\/(\S+)$/gm)].map(m => m[1]).sort();
  const [attest, upload] = signing.split("name: signed-offline-release");
  assert.deepEqual(paths(attest), expected);
  assert.deepEqual(paths(upload), [...expected, "qred.sigstore.json"]);
  const subjects = text => text.match(/for file in ([^;]+); do/)[1].split(" ").sort();
  assert.deepEqual(subjects(attest), expected);
  assert.deepEqual(subjects(read("docs/DEPLOYMENT.md")), expected);
  assert.match(attest, /for file in qred-registry\.json qred-sbom\.cdx\.json; do/);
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
  for (const path of [".env.local", "frontend/.env.production", ".dev.vars.local", "private.pem", "private.sk", "issuer.falcon", "issuer.key", "issuer.private-key.txt", "qred-ed25519-private-key.txt", "downloads/qred-ed25519-private-key (1).txt",
    "qred-ml-dsa-44-private-key.txt", "downloads/qred-ml-dsa-44-private-key (1).txt",
    "qred-ml-dsa-65-private-key.txt", "downloads/qred-ml-dsa-65-private-key (1).txt",
    "qred-ecdsa-p256-private-key.txt", "downloads/qred-ecdsa-p256-private-key (1).txt",
    "qred-falcon-mrm-512-private-key.txt", "downloads/qred-falcon-mrm-512-private-key (1).txt",
    "qred-falcon-mrm-1024-private-key.txt", "downloads/qred-falcon-mrm-1024-private-key (1).txt"]) {
    assert.ok(ignored(path), "Sensitive filename not ignored: " + path);
  }
  for (const path of [".env.example", "qred-ed25519-public-key.txt", "qred-ml-dsa-44-public-key.txt", "qred-ml-dsa-65-public-key.txt", "qred-ecdsa-p256-public-key.txt", "qred-falcon-mrm-512-public-key.txt", "qred-falcon-mrm-1024-public-key.txt"]) assert.ok(!ignored(path), "Public example unexpectedly ignored: " + path);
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

test("every offline registry job installs the locked runtime dependencies before loading crypto", () => {
  // byteCodec imports the local crypto provider even when an updater only decodes text.
  const workflow = read(".github/workflows/mobile-trust.yml");
  const jobs = workflow.split(/^  (?:states|refresh):$/m).slice(1);
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const steps = job.split(/^      - /m);
    const install = steps.findIndex(step => step.includes("run: npm ci --omit=dev --ignore-scripts --no-audit --no-fund"));
    const update = steps.findIndex(step => step.includes("node frontend/scripts/update"));
    assert.ok(install > 0 && install < update, "Registry update needs a clean install");
    assert.match(steps[install], /working-directory: frontend/);
    assert.doesNotMatch(steps[install], /if:/);
  }
});

test("offline updates propose only that source’s data and leave deployed pins and pending reviews intact", t => {
  const cwd = mkdtempSync(join(tmpdir(), "qred-registry-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, HOME: cwd, PATH: cwd + ":" + process.env.PATH,
    GITHUB_REPOSITORY: "local/fixture", GITHUB_SERVER_URL: "https://example.invalid",
    GITHUB_STEP_SUMMARY: join(cwd, "summary"), GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  const workflow = read(".github/workflows/mobile-trust.yml");
  assert.match(workflow, /fail-fast: false/);
  assert.match(workflow, /source: \[.*\bFdic\b/);
  assert.match(workflow, /node frontend\/scripts\/updateStateMdl\.mjs --update$/m);
  assert.doesNotMatch(workflow, /ilsos\.gov|mvdmt\.gov|--warn-page-timeout|--review/);
  const script = join(root, "tools/ci/propose_registry.sh");
  const propose = source => spawnSync("bash", [script, source], { cwd, env, encoding: "utf8" });
  writeFileSync(join(cwd, "gh"), `#!/bin/bash
case "$1 $2" in
  "pr list")
    if [[ $* != *"select(.isCrossRepository == false)"* ]]; then exit 3; fi
    if [[ $* == *"--state open"* ]]; then echo "$PENDING"; else echo 0; fi ;;
  "auth setup-git") ;;
  "pr create") [[ $DENY == yes ]] && exit 1; echo "$*" >> requests ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  git("init", "-b", "main");
  const dir = "frontend/src/registry/vci";
  mkdirSync(join(cwd, dir), { recursive: true });
  const write = (name, data) => writeFileSync(join(cwd, dir, name), data);
  const data = ["release.json", "vci_snapshot.json", "vci_snapshot.sig"];
  for (const name of [...data, "vci_snapshot.crt"]) write(name, "original");
  git("add", "--", dir);
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-m", "baseline");
  const base = git("rev-parse", "HEAD");
  git("init", "--bare", "-b", "main", "destination");
  git("remote", "add", "origin", join(cwd, "destination"));
  git("push", "origin", "HEAD:main");
  assert.equal(propose("Vci").status, 0);
  assert.equal(existsSync(join(cwd, "requests")), false);
  assert.notEqual(propose("unknown").status, 0);
  for (const name of data) write(name, "replacement");
  write("vci_snapshot.crt", "unreviewed");
  write("release.json", JSON.stringify({ sha256: "a".repeat(64), checkedAt: "yesterday" }));
  env.PENDING = "automation/registry-vci-pending";
  assert.equal(propose("Vci").status, 0);
  assert.equal(git("rev-parse", "HEAD"), base);
  git("reset", "-q", "HEAD", "--", dir);
  env.PENDING = "automation/registry-dotgov-another";
  env.DENY = "yes";
  const denied = propose("Vci");
  assert.equal(denied.status, 1);
  assert.match(denied.stdout, /Could not open the review/);
  const pushed = git("rev-parse", "HEAD");
  git("reset", "--mixed", base);
  delete env.DENY;
  write("vci_snapshot.sig", "different");
  const mismatch = propose("Vci");
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stdout, /Inspect it manually/);
  assert.equal(existsSync(join(cwd, "requests")), false);
  git("reset", "--mixed", base);
  write("vci_snapshot.sig", "replacement");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "different base");
  assert.match(propose("Vci").stdout, /Inspect it manually/);
  assert.equal(existsSync(join(cwd, "requests")), false);
  git("reset", "--mixed", base);
  const result = propose("Vci");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("-C", "destination", "rev-parse", "main"), base);
  const branch = git("-C", "destination", "branch", "--format=%(refname:short)", "--list", "automation/*");
  assert.match(branch, /^automation\/registry-vci-[0-9a-f]{16,40}$/);
  assert.equal(git("-C", "destination", "rev-parse", branch), pushed);
  assert.equal(git("rev-parse", "HEAD"), base);
  git("reset", "--mixed", pushed);
  assert.equal(git("diff", "--name-only", base, "HEAD"), data.map(name => dir + "/" + name).join("\n"));
  assert.ok(readFileSync(join(cwd, "requests"), "utf8").includes("--base main --head " + branch));
  write("release.json", JSON.stringify({ sha256: "b".repeat(64), checkedAt: "today" }));
  assert.equal(propose("Vci").status, 0);
  const branches = git("-C", "destination", "branch", "--list", "automation/registry-vci-*").split("\n");
  assert.equal(branches.length, 2);

  const fdic = "frontend/src/registry/fdic";
  mkdirSync(join(cwd, fdic), { recursive: true });
  writeFileSync(join(cwd, fdic, "domains.json"), "{}");
  writeFileSync(join(cwd, fdic, "release.json"), JSON.stringify({ index: "institutions_20261211100007" }));
  writeFileSync(join(cwd, fdic, "unrelated"), "outside the snapshot");
  const bankUpdate = propose("Fdic");
  assert.equal(bankUpdate.status, 0, bankUpdate.stderr);
  assert.equal(git("diff", "--name-only", "HEAD^", "HEAD"), [fdic + "/domains.json", fdic + "/release.json"].join("\n"));
  assert.match(git("-C", "destination", "branch", "--list", "automation/registry-fdic-*"), /registry-fdic-[0-9a-f]{20}$/);
});

test("CRL proposals append only to the inspected bot head and never replace concurrent work", t => {
  const cwd = mkdtempSync(join(tmpdir(), "qred-crl-review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const branch = "automation/registry-crl-" + "a".repeat(20);
  const env = { ...process.env, HOME: cwd, PATH: cwd + ":" + process.env.PATH,
    GITHUB_REPOSITORY: "local/fixture", GITHUB_STEP_SUMMARY: join(cwd, "summary"), GIT_CONFIG_NOSYSTEM: "1",
    BRANCH: branch };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  const dir = "frontend/src/registry/crl";
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  for (const path of [dir, "tools/ci", "frontend/scripts"]) mkdirSync(join(cwd, path), { recursive: true });
  write("tools/ci/refreshPendingCrl.mjs", read("tools/ci/refreshPendingCrl.mjs"));
  // Isolate Git publication from signature checks covered by updateCrl.test.js.
  write("frontend/src/parseJson.js", "export const parseJson = JSON.parse;");
  write("frontend/scripts/updateCrl.mjs", `
    export async function refreshPending(pending, candidate) {
      if (pending.bytes.equals(candidate.bytes)) return null;
      if (pending.release.sha256 !== "pending" || candidate.release.sha256 !== "fresh") throw Error("wrong inputs");
      return candidate;
    }
  `);
  write("gh", `#!/bin/bash
set -eu
case "$1 $2" in
  "pr list") printf '%s\\t526\\n' "$BRANCH" ;;
  "auth setup-git") ;;
  "api "*/commits*)
    printf '[{"sha":"%s","author":{"login":"%s"},"committer":{"login":"github-actions[bot]"},"parents":[{}]}]' "$TIP" "$AUTHOR" ;;
  "api repos/local/fixture/pulls/526")
    if [[ -e seen && $RACE == yes ]]; then git -C remote update-ref "refs/heads/$BRANCH" "$OTHER"; fi
    touch seen
    printf '{"state":"open","draft":false,"user":{"login":"github-actions[bot]"},"commits":1,"base":{"ref":"main"},"head":{"repo":{"full_name":"local/fixture"},"ref":"%s","sha":"%s"}}' "$BRANCH" "$TIP" ;;
  *) exit 2 ;;
esac
`);
  execFileSync("chmod", ["+x", join(cwd, "gh")]);
  const put = value => {
    write(dir + "/lists.json", value);
    write(dir + "/release.json", JSON.stringify({ sha256: value }) + "\n");
  };
  const commit = () => {
    git("add", "--", dir);
    git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-m", "snapshot");
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  git("init", "--bare", "-b", "main", "remote");
  git("remote", "add", "origin", join(cwd, "remote"));
  put("base");
  const base = commit();
  git("push", "origin", "HEAD:main");
  put("pending");
  env.TIP = commit();
  git("push", "origin", "HEAD:refs/heads/" + branch);
  write("extra", "unreviewed");
  git("add", "extra");
  env.OTHER = commit();
  git("push", "origin", "HEAD:refs/heads/other");
  git("reset", "--hard", base);
  put("fresh");
  const propose = () => {
    git("reset", "--quiet", "HEAD");
    rmSync(join(cwd, "seen"), { force: true });
    return spawnSync("bash", [join(root, "tools/ci/propose_registry.sh"), "Crl"], { cwd, env, encoding: "utf8" });
  };
  const tip = () => git("-C", "remote", "rev-parse", branch);
  env.RACE = "no";
  env.AUTHOR = "maintainer";
  assert.match(propose().stderr, /manual edits/);
  assert.equal(tip(), env.TIP);
  env.AUTHOR = "github-actions[bot]";
  env.RACE = "yes";
  const race = propose();
  assert.notEqual(race.status, 0);
  assert.match(race.stderr, /stale info|rejected|cannot lock ref/);
  assert.equal(tip(), env.OTHER);
  const initial = env.TIP;
  env.TIP = env.OTHER;
  env.RACE = "no";
  assert.match(propose().stderr, /unexpected files/);
  git("-C", "remote", "update-ref", "refs/heads/" + branch, initial);
  env.TIP = initial;
  const result = propose();
  assert.equal(result.status, 0, result.stderr);
  const pushed = tip();
  assert.equal(git("-C", "remote", "rev-parse", pushed + "^"), initial);
  assert.equal(git("-C", "remote", "show", pushed + ":" + dir + "/lists.json"), "fresh");
  assert.equal(git("-C", "remote", "rev-parse", "main"), base);
  assert.equal(git("rev-parse", "HEAD"), base);
  env.TIP = pushed;
  assert.equal(propose().status, 0);
  assert.equal(tip(), pushed);
});

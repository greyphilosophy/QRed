#!/usr/bin/env node
// Build separately with buildBrowserSmoke.mjs, serve build-smoke locally with
// Vite preview, then pass --url http://127.0.0.1:4175. Never starts a server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { OCR_ASSET_PATH } from "../../src/ocrEngine.js";
import { resources } from "../../src/restricted/assets.js";

const [publicWasm] = resources(true);
const installOcr = new Set(["worker.min.js", "eng.traineddata.gz", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-lstm.wasm.js"]
  .map(name => OCR_ASSET_PATH + "/" + name));
function checkVerifierResources(requests) {
  // Installation saves OCR and PDF decoders. The page must still leave them idle before document selection.
  const loaded = requests.filter(({ serviceWorker, path }) => {
    if (serviceWorker && (installOcr.has(path) || /^\/pdfjs\/\d+\.\d+\.\d+\/wasm\/[\w-]+\.wasm$/.test(path))) return false;
    return /\/ocr\/|traineddata|\.wasm$/.test(path);
  }).map(request => request.path);
  assert.deepEqual([...new Set(loaded)], [publicWasm.path], "Expected only the pinned public verifier outside offline preparation");
}

const args = {};
for (let index = 2; index < process.argv.length; index += 2) {
  assert.ok(["--url", "--app-url", "--fixtures", "--output-dir", "--playwright", "--chromium", "--skip-qr", "--preflight-only"].includes(process.argv[index]));
  assert.ok(process.argv[index + 1]); args[process.argv[index].slice(2)] = process.argv[index + 1];
}
assert.ok(args.url, "Use --url http://127.0.0.1:4175 for the separately served build-smoke directory");
const base = new URL(args.url);
assert.ok(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Only a local preview is allowed");
const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = resolve(args.fixtures || join(frontend, "../tests/fixtures/verification-browser"));
const outputDir = resolve(args["output-dir"] || join(frontend, "../../improvements-validation/browser"));
const hash = value => createHash("sha256").update(value).digest("hex");
const readJson = async path => { const bytes = await readFile(path); return { bytes, value: JSON.parse(bytes) }; };
let provenance;
try { provenance = await readJson(join(fixtures, "provenance.json")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
for (const input of provenance?.value.files || []) {
  assert.ok(!input.path.startsWith("/") && !input.path.split(/[\\/]/u).includes(".."), "Invalid fixture path");
  const bytes = await readFile(join(fixtures, input.path));
  assert.equal(bytes.length, input.bytes, `Fixture size changed: ${input.path}`);
  assert.equal(hash(bytes), input.sha256, `Fixture hash changed: ${input.path}`);
}
const manifest = await readJson(join(fixtures, "corpus/manifest.json"));
const inkCase = manifest.value.cases.find(item => item.id === "core--letter--standard--w010--a013--clean");
assert.ok(inkCase);
const inkPng = await readFile(join(fixtures, "corpus", inkCase.pngPath));
assert.equal(hash(inkPng), inkCase.imageSha256, "Original ink fixture PNG changed");
const baseline = await readJson(join(fixtures, "ocr/raw", `${inkCase.id}__primary-fix-pipeline.json`));
assert.ok(Array.isArray(baseline.value.reading.words) && baseline.value.reading.words.length);
const buildManifest = await readJson(join(frontend, "build-smoke/smoke-build.json"));
for (const [path, expected] of Object.entries(buildManifest.value.sourceFiles)) {
  assert.equal(hash(await readFile(join(frontend, path))), expected, `Source changed after smoke build: ${path}`);
}
let qr;
if (args["skip-qr"] !== "true") {
  const manifest = await readJson(join(fixtures, "density-corpus/manifest.json"));
  const fixture = manifest.value.cases.find(item => item.id === "density--letter--visual--w010--a000--print-jpeg");
  assert.ok(fixture, "Dense QR smoke fixture is missing");
  const png = await readFile(join(fixtures, "density-corpus", fixture.pngPath));
  assert.equal(hash(png), fixture.imageSha256, "Original dense QR fixture PNG changed");
  qr = { fixture, png, seal: manifest.value.seals[fixture.sealId], manifestSha256: hash(manifest.bytes) };
}
if (args["preflight-only"] === "true") {
  console.log(JSON.stringify({ preflight: "passed", browserExecuted: false, fixtures,
    checkedBundleFiles: provenance?.value.files.length || 0,
    inkFixture: inkCase.id, qrFixture: qr?.fixture.id, sourceFingerprint: buildManifest.value.sourceFingerprint }, null, 2));
  process.exit(0);
}
const playwrightPath = args.playwright || (process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES
  ? join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES, "playwright/index.mjs") : undefined);
const { chromium } = playwrightPath ? await import(pathToFileURL(resolve(playwrightPath)).href) : await import("playwright");
await mkdir(outputDir, { recursive: true });
const report = {
  version: 1, startedAt: new Date().toISOString(), complete: false,
  scope: "Actual Chromium workers and mobile-viewport inspection UI with saved independent OCR. This is not new browser OCR or a physical-phone benchmark.",
  limits: ["Desktop CPU in Chromium mobile emulation; no physical phone, iOS/WebKit, camera, battery, thermal or operating-system memory-pressure measurements.",
    "Ink entry is explicitly enabled in a separate validation bundle; the default application remains gated off.",
    "A provided-checks snapshot exercises the actual review component, not a new end-to-end camera/OCR session."],
  url: new URL("/scripts/verificationImprovements/browserSmoke.html", base).href,
  sourceFingerprint: buildManifest.value.sourceFingerprint, revision: buildManifest.value.revision,
  buildManifestSha256: hash(buildManifest.bytes), viewport: { width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  fixture: { id: inkCase.id, pngSha256: inkCase.imageSha256, pixelSha256: inkCase.pixelSha256,
    manifestSha256: hash(manifest.bytes), baselineSha256: hash(baseline.bytes), savedWordCount: baseline.value.reading.words.length },
  ...(provenance ? { fixtureBundle: { provenanceSha256: hash(provenance.bytes), checkedFiles: provenance.value.files.length } } : {}),
  consoleErrors: [], pageErrors: [], externalRequests: [], requests: [], layoutChecks: [], screenshots: [],
};
let browser, context, page;
const save = () => writeFile(join(outputDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
async function layout(label, target = page, checks = report.layoutChecks) {
  const result = await target.evaluate(() => {
    const dialog = document.querySelector("dialog[open]")?.getBoundingClientRect();
    return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      dialog: dialog ? { x: dialog.x, right: dialog.right, width: dialog.width } : null };
  });
  assert.ok(result.documentWidth <= result.width + 1 && result.bodyWidth <= result.width + 1, `${label}: horizontal document overflow`);
  if (result.dialog) assert.ok(result.dialog.x >= -1 && result.dialog.right <= result.width + 1, `${label}: dialog exceeds viewport`);
  checks.push({ label, ...result });
}
async function screenshot(name, fullPage = false, target = page) {
  await target.screenshot({ path: join(outputDir, name), fullPage }); report.screenshots.push(name);
}
async function selectReading(index) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const heading = await page.locator(".photo-finding-heading").textContent();
    const current = Number(heading.match(/Reading (\d+) of/)[1]) - 1;
    if (current === index) return;
    await page.getByRole("button", { name: current < index ? "Next reading" : "Previous reading", exact: true }).tap();
  }
  throw new Error("Could not navigate to actual discovery region");
}
function scoreQr(actual) {
  assert.equal(actual.pngSha256, qr.fixture.imageSha256);
  assert.equal(actual.beforeSha256, qr.fixture.pixelSha256);
  // The manifest's expected payload is compared only after worker recognition.
  actual.decoded.forEach(item => { item.exactExpectedPayload = item.payloadSha256 === qr.seal.payloadSha256; });
  assert.ok(actual.decoded.some(item => item.exactExpectedPayload && item.status === "VALID" && item.signatureValid), "Dense QR did not recover the exact authenticated payload");
  return actual;
}
async function checkProductionKeyEntry(viewport, reportKey) {
  if (!args["app-url"]) return;
  const url = new URL(args["app-url"]);
  assert.ok(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Production UI check must also be local");
  const result = report[reportKey] = { url: url.href, viewport, consoleErrors: [], pageErrors: [], externalRequests: [], requests: [], layoutChecks: [], complete: false,
    scope: "Actual default production home, document-first File entry, optional key disclosure inside the check, and local public-key import; no camera capture or OCR." };
  const screenshotPrefix = `production-${viewport.width}x${viewport.height}`;
  const appContext = await browser.newContext({ viewport, screen: viewport,
    deviceScaleFactor: 1, isMobile: true, hasTouch: true, serviceWorkers: "allow" });
  await appContext.route(/^https?:\/\//, async route => {
    if (new URL(route.request().url()).origin === url.origin) await route.continue();
    else { result.externalRequests.push(route.request().url()); await route.abort(); }
  });
  appContext.on("request", request => result.requests.push({
    path: new URL(request.url()).pathname, resourceType: request.resourceType(), serviceWorker: Boolean(request.serviceWorker()),
  }));
  const appPage = await appContext.newPage(); appPage.setDefaultTimeout(10000);
  appPage.on("console", message => { if (message.type() === "error") result.consoleErrors.push(message.text()); });
  appPage.on("pageerror", error => result.pageErrors.push(error.message));
  try {
    await appPage.goto(url.href, { waitUntil: "networkidle" });
    await appPage.getByRole("heading", { name: "Check document", exact: true }).waitFor();
    assert.equal(await appPage.locator("#issuer-key-options").evaluate(details => details.open), false);
    await layout("production home", appPage, result.layoutChecks); await screenshot(`${screenshotPrefix}-home.png`, true, appPage);
    const home = appPage.locator('[data-qred-view="home"]');
    assert.equal(await home.getByText("More options", { exact: true }).count(), 0);
    assert.equal(await home.getByText("Use issuer public key", { exact: true }).count(), 0);
    assert.equal(await home.locator('input[type="file"]').count(), 0);
    assert.equal(await home.getByRole("button", { name: "Camera", exact: true }).isVisible(), true);
    const [chooser] = await Promise.all([
      appPage.waitForEvent("filechooser"),
      home.getByRole("button", { name: "File", exact: true }).tap(),
    ]);
    await chooser.setFiles([]);
    const check = appPage.locator('[data-qred-view="check"]');
    await check.waitFor({ state: "visible" });
    await layout("production document check", appPage, result.layoutChecks);
    assert.equal(await appPage.locator("#issuer-key-options").evaluate(details => details.open), false);
    await appPage.locator("#issuer-key-options > summary").tap();
    assert.equal(await appPage.locator("#issuer-key-options").evaluate(details => details.open), true);
    await layout("production optional key disclosure", appPage, result.layoutChecks);
    const publicKey = manifest.value.seals[inkCase.sealId].publicKey;
    await appPage.getByLabel("Open issuer public key file", { exact: true }).setInputFiles({
      name: "qred-ed25519-public-key.txt", mimeType: "text/plain", buffer: Buffer.from(publicKey + "\n"),
    });
    await appPage.getByText("Public key opened. New and collected seals are checked with this key.", { exact: true }).waitFor();
    await layout("production key imported before capture", appPage, result.layoutChecks);
    await screenshot(`${screenshotPrefix}-key-import.png`, true, appPage);
    await appPage.locator("#issuer-key-options > summary").tap();
    assert.equal(await appPage.locator("#issuer-key-options").evaluate(details => details.open), false);
    await appPage.getByRole("button", { name: "QRed home", exact: true }).tap();
    await appPage.getByRole("heading", { name: "Check document", exact: true }).waitFor();
    await layout("production home after import", appPage, result.layoutChecks);
    assert.equal(await home.getByText("More options", { exact: true }).count(), 0);
    assert.equal(await home.getByRole("button", { name: "Return to document check", exact: true }).count(), 0);
    await appPage.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");
    assert.equal(result.consoleErrors.length, 0); assert.equal(result.pageErrors.length, 0); assert.equal(result.externalRequests.length, 0);
    checkVerifierResources(result.requests);
    result.complete = true;
  } catch (error) {
    try { await screenshot(`${screenshotPrefix}-failure.png`, true, appPage); } catch { /* Preserve original failure. */ }
    throw error;
  } finally { await appContext.close(); }
}
try {
  browser = await chromium.launch({ ...(args.chromium ? { executablePath: resolve(args.chromium) } : {}), headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 },
    deviceScaleFactor: 1, isMobile: true, hasTouch: true, serviceWorkers: "allow" });
  await context.route(/^https?:\/\//, async route => {
    if (new URL(route.request().url()).origin === base.origin) await route.continue();
    else { report.externalRequests.push(route.request().url()); await route.abort(); }
  });
  context.on("request", request => report.requests.push({ path: new URL(request.url()).pathname, resourceType: request.resourceType() }));
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on("console", message => { if (message.type() === "error") report.consoleErrors.push(message.text()); });
  page.on("pageerror", error => report.pageErrors.push(error.message));
  await page.goto(report.url, { waitUntil: "networkidle" });
  await page.waitForFunction(() => Boolean(window.__qredBrowserSmoke));
  report.browserVersion = browser.version();
  report.original = await page.evaluate(input => window.__qredBrowserSmoke.initialize(input), {
    pngBase64: inkPng.toString("base64"),
    observations: baseline.value.reading.words.map(({ bbox, confidence }) => ({ bbox, confidence })),
  });
  assert.equal(report.original.pngSha256, inkCase.imageSha256);
  assert.equal(report.original.pixelSha256, inkCase.pixelSha256);
  assert.ok(report.original.maxTouchPoints > 0);
  report.onlineInk = await page.evaluate(() => window.__qredBrowserSmoke.runInk({ primary: true }));
  assert.ok(report.onlineInk.result.regions.length > 0, "Faint-addition fixture produced no discovery region");
  report.buildGate = await page.evaluate(input => window.__qredBrowserSmoke.checkBuildGate(input), {
    word: baseline.value.reading.words.find(word => word.confidence >= 85 && word.bbox),
  });
  report.pixelBudget = await page.evaluate(() => window.__qredBrowserSmoke.runInk({ maxPixels: 200000 }));
  assert.equal(report.pixelBudget.result.complete, false);
  assert.equal(report.pixelBudget.result.reason, "pixel-limit");
  report.timeBudget = await page.evaluate(() => window.__qredBrowserSmoke.deadlineInk());
  assert.equal(report.timeBudget.result.complete, false);
  assert.equal(report.timeBudget.result.reason, "deadline");
  assert.ok(report.timeBudget.elapsedMs < 1500, "Hard deadline was not observed promptly");
  report.cancelPendingRead = await page.evaluate(() => window.__qredBrowserSmoke.cancelInk("pending-read"));
  report.cancelAfterTransfer = await page.evaluate(() => window.__qredBrowserSmoke.cancelInk("after-transfer"));

  const seal = manifest.value.seals[inkCase.sealId];
  report.review = await page.evaluate(input => window.__qredBrowserSmoke.mountReview(input), {
    seals: seal.seals, publicKey: seal.publicKey, reading: baseline.value.reading,
  });
  const signer = page.getByRole("region", { name: "Signer information", exact: true });
  await signer.waitFor();
  assert.equal(await page.locator(".photo-finding-heading").count(), 0);
  const signingKeyId = await signer.locator("code").innerText();
  assert.match(signingKeyId, /^[0-9a-f]{16}$/);
  await layout("signer information");
  await signer.getByRole("button", { name: "Continue to page review", exact: true }).tap();
  const inspectionIndex = report.review.items.findIndex(item => /^ink-\d+$/.test(item.id));
  assert.ok(inspectionIndex >= 0);
  await selectReading(inspectionIndex);
  await layout("inspection card"); await screenshot("inspection-card.png", true);
  const card = page.locator(".photo-differences > ol > li");
  const originalUrl = await card.locator("svg image").first().getAttribute("href");
  await page.getByRole("button", { name: "Enlarge page location", exact: true }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  assert.equal(await dialog.locator("svg image").getAttribute("href"), originalUrl);
  assert.equal(await dialog.locator("svg").getAttribute("viewBox"), `0 0 ${inkCase.width} ${inkCase.height}`);
  await layout("full-page modal"); await screenshot("full-page-modal.png");
  await dialog.getByRole("button", { name: "Show close-up", exact: true }).tap();
  await dialog.getByRole("heading", { name: "Enlarged close-up", exact: true }).waitFor();
  const closeupViewBox = await dialog.locator("svg").getAttribute("viewBox");
  assert.notEqual(closeupViewBox, `0 0 ${inkCase.width} ${inkCase.height}`);
  const highlight = dialog.getByRole("checkbox", { name: "Show highlight", exact: true });
  assert.equal(await highlight.isChecked(), true);
  await highlight.tap(); assert.equal(await highlight.isChecked(), false);
  assert.equal(await dialog.locator("svg rect").count(), 0);
  await highlight.tap(); assert.equal(await highlight.isChecked(), true);
  assert.ok(await dialog.locator("svg rect").count() > 0);
  await dialog.getByRole("button", { name: "200%", exact: true }).tap();
  await layout("close-up at 200 percent");
  await dialog.getByRole("button", { name: "Fit", exact: true }).tap();
  await screenshot("close-up-modal.png");
  await dialog.getByRole("button", { name: "Back to review", exact: true }).tap();
  await dialog.waitFor({ state: "hidden" });
  assert.notEqual(await page.evaluate(() => document.body.style.overflow), "hidden");
  await page.getByRole("button", { name: "Enlarge close-up", exact: true }).tap();
  await dialog.getByRole("heading", { name: "Enlarged close-up", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Show full page", exact: true }).tap();
  await dialog.getByRole("heading", { name: "Page location", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Back to review", exact: true }).tap();
  const autoAdvance = card.getByRole("checkbox", { name: "Automatically load next", exact: true });
  assert.equal(await autoAdvance.isChecked(), true);
  await autoAdvance.uncheck();
  assert.equal(await autoAdvance.isChecked(), false);
  for (const label of ["No difference", "Difference found", "Can't tell"]) {
    const button = card.getByRole("button", { name: label, exact: true });
    await button.tap(); assert.equal(await button.getAttribute("aria-pressed"), "true");
  }
  await page.getByRole("button", { name: "Review summary", exact: true }).first().tap();
  const summary = page.getByRole("region", { name: "Review summary", exact: true });
  await summary.waitFor();
  assert.equal(await summary.getByRole("region", { name: "Signer information", exact: true }).locator("code").innerText(), signingKeyId);
  const totals = await summary.locator(".review-totals > div").evaluateAll(nodes => Object.fromEntries(nodes.map(node =>
    [node.querySelector("dt").textContent, Number(node.querySelector("dd").textContent)])));
  assert.equal(totals["Can't tell"], 1); assert.equal(totals["No difference"], 0); assert.equal(totals["Difference found"], 0);
  report.review.summaryTotals = totals; report.review.closeupViewBox = closeupViewBox;
  await layout("review summary"); await screenshot("review-summary.png", true);
  await summary.getByRole("button", { name: "Continue review", exact: true }).tap();
  await selectReading(inspectionIndex);
  assert.equal(await card.getByRole("button", { name: "Can't tell", exact: true }).getAttribute("aria-pressed"), "true");
  await card.getByRole("button", { name: "Can't tell", exact: true }).tap();
  assert.equal(await card.getByRole("button", { name: "Can't tell", exact: true }).getAttribute("aria-pressed"), "false");
  await card.getByRole("button", { name: "Difference found", exact: true }).tap();
  await layout("returned review with changed decision");
  report.review.interactionsPassed = ["Default automatic advance with manual-review opt-out", "All three inspection decisions", "Decision replacement and clearing", "Full page and close-up from both entry buttons",
    "Highlight off and on", "200 percent zoom and fit", "Summary counts", "Back from summary with preserved decision"];

  if (qr) {
    report.qrFixture = { id: qr.fixture.id, imageSha256: qr.fixture.imageSha256, pixelSha256: qr.fixture.pixelSha256,
      manifestSha256: qr.manifestSha256, expectedPayloadSha256: qr.seal.payloadSha256 };
    report.onlineQr = scoreQr(await page.evaluate(input => window.__qredBrowserSmoke.runQr(input), {
      pngBase64: qr.png.toString("base64"), publicKey: qr.seal.publicKey,
    }));
  }
  report.warm = await page.evaluate(() => window.__qredBrowserSmoke.warmOffline());
  await context.setOffline(true);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  report.offlineInk = await page.evaluate(() => window.__qredBrowserSmoke.runInk());
  assert.deepEqual(report.offlineInk.result, report.onlineInk.result, "Offline discovery changed the result");
  report.offlineCancel = await page.evaluate(() => window.__qredBrowserSmoke.cancelInk("after-transfer"));
  if (qr) report.offlineQr = scoreQr(await page.evaluate(input => window.__qredBrowserSmoke.runQr(input), {
    pngBase64: qr.png.toString("base64"), publicKey: qr.seal.publicKey,
  }));
  await layout("offline review");
  report.cleanup = await page.evaluate(() => window.__qredBrowserSmoke.cleanup());
  assert.equal(report.cleanup.liveWorkers, 0); assert.equal(report.cleanup.maxLiveWorkers, 1);
  assert.ok(report.cleanup.workers.every(worker => worker.terminated && !worker.errors.length));
  assert.equal(report.externalRequests.length, 0);
  assert.equal(report.consoleErrors.length, 0); assert.equal(report.pageErrors.length, 0);
  checkVerifierResources(report.requests);
  await checkProductionKeyEntry({ width: 390, height: 844 }, "productionUi");
  await checkProductionKeyEntry({ width: 320, height: 568 }, "compactProductionUi");
  report.complete = true;
} catch (error) {
  report.error = { name: error.name, message: error.message, stack: error.stack };
  if (page && !page.isClosed()) {
    try { await screenshot("failure.png", true); } catch { /* Preserve the original failure. */ }
    try { report.failureDiagnostics = await page.evaluate(() => window.__qredBrowserSmoke?.diagnostics()); } catch { /* Page unavailable. */ }
    try { report.cleanup = await page.evaluate(() => window.__qredBrowserSmoke?.cleanup()); } catch { /* Browser close releases resources. */ }
  }
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await browser?.close();
  await save();
}
console.log(JSON.stringify({ complete: report.complete, report: join(outputDir, "report.json"),
  inkMs: report.onlineInk?.elapsedMs, offlineInkMs: report.offlineInk?.elapsedMs,
  qrMs: report.onlineQr?.elapsedMs, offlineQrMs: report.offlineQr?.elapsedMs,
  error: report.error?.message }, null, 2));

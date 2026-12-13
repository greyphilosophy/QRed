/* @vitest-environment jsdom */
import "./testSupport/accountPins.js";
import { webcrypto } from "node:crypto";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { PDFDocument } from "pdf-lib";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signAsync } from "@noble/ed25519";
import { AUTH_PROVIDERS, authProvider } from "./authProviders.js";
import { attestationMessage, pageCommitment } from "./attestation.js";
import { decodeBase64Url, encodeBase64Url, qrPayloadBytes, sealString } from "./sealFormat.js";
import { createQRedSeals } from "./qredSealer.js";
import { generateSigningKeyPair } from "./signingKeys.js";
import { createDocumentBundle } from "./documentBundle.js";
import App from "./App.jsx";
import { useSealVerification } from "./SealVerification.jsx";
import { decodeSeal } from "./qredVerifier.js";
import { scanPhotoInWorker } from "./qr/photoScanClient.js";
import { scanPdfSeals } from "./verifier/scanPdf.js";
import { readScanPhotoZip } from "./qr/scanPhotoArchive.js";
import * as photoOcr from "./verifier/photoOcr.js";
import * as pdfPhotos from "./verifier/pdfPagePhoto.js";
import { attachFinalPdfReceipt } from "./pdf/finalPdfReceipt.js";
import { verifySealCollection } from "./sealCollection.js";

const scanner = vi.hoisted(() => ({ props: null }));
const verificationView = vi.hoisted(() => ({ props: null }));
vi.mock("./QrScanner.jsx", () => ({ QrScanner: (props) => {
  scanner.props = props;
  return <button type="button" onClick={props.onReview}>Review captured pages</button>;
} }));
vi.mock("./SealVerification.jsx", async importOriginal => {
  const actual = await importOriginal();
  const ActualSealVerification = actual.SealVerification;
  return { ...actual, SealVerification: props => {
    verificationView.props = props;
    return <ActualSealVerification {...props} />;
  } };
});
vi.mock("./PdfSealForm.jsx", () => ({ PdfSealForm: () => null }));
vi.mock("./qr/photoScanClient.js", () => ({ preparePhotoScanner: vi.fn(), scanPhotoInWorker: vi.fn() }));
vi.mock("./verifier/scanPdf.js", async importOriginal => ({ ...await importOriginal(), scanPdfSeals: vi.fn() }));
vi.mock("./qr/scanPhotoArchive.js", async importOriginal => ({ ...await importOriginal(), readScanPhotoZip: vi.fn() }));
const privateKey = "txzqca0BtMpjGTzQWh_FnBgQyiGjuf1mdhBMzCutAes=";
const publicKey = "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q=";

function selectKey(text, name = "issuer.txt") {
  fireEvent.change(screen.getByLabelText("Open issuer public key file"), {
    target: { files: [{ name, size: text.length, text: async () => text }] },
  });
}

function renderCameraApp() {
  const view = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Camera", exact: true }));
  return view;
}

function renderFilesApp() {
  const view = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  return view;
}

async function scanSeals(texts) {
  if (!screen.queryByRole("button", { name: "Review captured pages" })) {
    fireEvent.click(screen.getByRole("button", { name: "Camera", exact: true }));
  }
  await act(async () => texts.forEach(text => scanner.props.onSealDetected(text)));
  fireEvent.click(screen.getByRole("button", { name: "Review captured pages" }));
  await waitFor(() => expect(document.querySelector('[data-qred-view="check"]').hidden).toBe(false));
}

function choosePhoto(files) {
  if (document.querySelector('[data-qred-view="check"]').hidden) {
    fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  }
  fireEvent.change(screen.getByLabelText("Choose QR image"), { target: { files } });
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  scanner.props = null; verificationView.props = null;
  vi.mocked(scanPhotoInWorker).mockReset();
  vi.mocked(scanPdfSeals).mockReset();
  vi.mocked(readScanPhotoZip).mockReset();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("opens the issuer key inside a document check before the first camera scan and authenticates that scan", async () => {
  const { seals } = await createQRedSeals({ content: "First scan with an issuer key", privateKey, publicKey });
  render(<App />);
  const details = document.getElementById("issuer-key-options");
  expect(details.open).toBe(false);
  expect(verificationView.props.verification.seals).toEqual([]);
  expect(screen.queryByText("More options", { exact: true })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  expect(document.querySelector('[data-qred-view="check"]').hidden).toBe(false);
  expect(details.open).toBe(false);
  fireEvent.click(details.querySelector("summary"));
  expect(details.open).toBe(true);
  expect(scanner.props).toBeNull();
  selectKey(publicKey + "\n");
  await screen.findByText(/Public key opened/);
  expect(verificationView.props.verification.seals).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Camera", exact: true }));
  expect(scanner.props.publicKey).toBe(publicKey.replace(/=$/, ""));
  await scanSeals(seals);
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  const signer = screen.getByRole("region", { name: "Signer information" });
  expect(signer.querySelector("code").textContent).toBe(verificationView.props.verification.results[0].key_id);
  expect(signer.closest("details")).toBeNull();
  expect(signer.textContent).not.toContain("Account attestation signed by");
  expect(signer.textContent).not.toContain(publicKey);
  expect(signer.textContent).not.toContain(privateKey);
  expect(within(signer).queryByRole("radio")).toBeNull();
});

const did = "did:web:records.example";
const issuerDid = did + "#doc";
const lookupUrl = "https://records.example/.well-known/did.json";

function publishKey(key = publicKey) {
  const pq = /^QRed-(ML-DSA-44|ML-DSA-65)-public:(.+)$/.exec(key);
  const jwk = pq
    ? { kty: "AKP", alg: pq[1], pub: pq[2] }
    : { kty: "OKP", crv: "Ed25519", x: key.replace(/=$/, "") };
  return Response.json({ id: did, assertionMethod: [
    { id: "#doc", type: "JsonWebKey", controller: did, publicKeyJwk: jwk },
  ] });
}

it.each(["Ed25519", "ML-DSA-44", "ML-DSA-65"])("rechecks %s signatures locally only after consent and never saves the key", async algorithm => {
  const keys = await generateSigningKeyPair(algorithm);
  const record = await createQRedSeals({ content: "Private text", ...keys, issuerDid,
    pageContext: { pageNumber: 1, pageCount: 1 } });
  const { seals } = algorithm === "ML-DSA-65" ? await createDocumentBundle([record]) : record;
  const requests = [];
  fetch.mockImplementation(async url => {
    if (url === "/api/keys/default") return Response.json({ public_key: publicKey, source: "worker-environment" });
    if (url !== lookupUrl) throw Error("Offline");
    requests.push(url);
    return publishKey(keys.publicKey);
  });
  renderCameraApp();
  await waitFor(() => expect(verificationView.props.verification.publicKey).toBe(publicKey));
  await scanSeals(seals);
  fireEvent.click(await screen.findByRole("button", { name: "Continue offline" }));
  expect(verificationView.props.verification.results[0].status).toBe("UNVERIFIED");
  fireEvent.click(screen.getByRole("button", { name: "Show online lookup" }));
  expect(requests).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Look up key" }));
  await screen.findByText("Signer identity unconfirmed.");
  expect(verificationView.props.verification.results[0]).toMatchObject({
    status: "VALID", signature_valid: true, externalSource: { id: issuerDid, host: "records.example", provider: "did:web" },
  });
  expect(verificationView.props.verification.publicKey).toBe(publicKey);
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  await scanSeals(seals);
  await screen.findByRole("button", { name: "Look up key" });
  expect(requests).toEqual([lookupUrl]);
});

it("waits for the native key check before offering to contact an outside source", async () => {
  const { seals } = await createQRedSeals({ content: "Private text", privateKey, publicKey, issuerDid });
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  fetch.mockImplementation(url => url === "/api/keys/default" ? pending : Promise.reject(Error("offline")));
  renderCameraApp();
  await scanSeals(seals);
  await screen.findByRole("heading", { name: "UNVERIFIED", hidden: true });
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
  await act(async () => resolve(Response.json({ public_key: publicKey, source: "worker-environment" })));
  await screen.findByRole("heading", { name: "Seal authenticated", hidden: true });
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url === lookupUrl)).toBe(false);
});

it("keeps a failed signature invalid even when the source publishes the intended key", async () => {
  const { seals } = await createQRedSeals({ content: "Private text", privateKey, publicKey, issuerDid });
  const bytes = qrPayloadBytes(seals[0]);
  bytes[bytes.length - 1] ^= 1;
  renderCameraApp();
  await scanSeals([sealString(bytes)]);
  const lookup = await screen.findByRole("button", { name: "Look up key" });
  fetch.mockResolvedValueOnce(publishKey());
  fireEvent.click(lookup);
  await screen.findByRole("heading", { name: "INVALID", hidden: true });
  expect(verificationView.props.verification.results[0].externalSource).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
});

it("discards an outstanding answer when the user chooses a different local key", async () => {
  const { seals } = await createQRedSeals({ content: "Private text", privateKey, publicKey, issuerDid });
  renderCameraApp();
  await scanSeals(seals);
  const lookup = await screen.findByRole("button", { name: "Look up key" });
  let resolve;
  fetch.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  fireEvent.click(lookup);
  const [url, { signal }] = fetch.mock.lastCall;
  expect(url).toBe(lookupUrl);
  selectKey("Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=");
  await screen.findByRole("heading", { name: "INVALID", hidden: true });
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(publishKey()));
  expect(verificationView.props.verification.results[0].status).toBe("INVALID");
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
  selectKey(publicKey);
  await screen.findByRole("heading", { name: "Seal authenticated", hidden: true });
  expect(verificationView.props.verification.results[0].externalSource).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Look up key" })).toBeNull();
});

it("passes a key opened before any seal to the first selected-photo worker", async () => {
  vi.stubGlobal("Image", class {
    naturalWidth = 20; naturalHeight = 30;
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:first-key-photo"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }),
  });
  vi.mocked(scanPhotoInWorker).mockResolvedValue({ status: "feedback", message: "No readable seal found." });
  renderFilesApp();
  fireEvent.click(document.querySelector("#issuer-key-options > summary"));
  selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  expect(verificationView.props.verification.seals).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new File(["synthetic"], "first-page.png", { type: "image/png" })] },
  });
  await waitFor(() => expect(scanPhotoInWorker).toHaveBeenCalledOnce());
  expect(vi.mocked(scanPhotoInWorker).mock.calls[0][1]).toMatchObject({
    publicKey: publicKey.replace(/=$/, ""), returnPayload: true, signal: expect.any(AbortSignal),
  });
  await screen.findByText(text => text.startsWith("No readable seal found."));
});

it("does not accept late camera or file callbacks from a cleared session", async () => {
  const { seals } = await createQRedSeals({ content: "Ended check", privateKey, publicKey });
  const { result } = renderHook(useSealVerification);
  const oldAdd = result.current.addSeal;
  const oldRetake = result.current.replacePhoto;
  const oldActivity = result.current.markActivity;
  act(() => result.current.markActivity());
  expect(result.current.hasActivity).toBe(true);
  act(() => result.current.clear());
  expect(result.current.hasActivity).toBe(false);
  await act(async () => { oldActivity(); await oldAdd(seals[0]); });
  act(() => oldRetake(decodeSeal(seals[0]).document_id, new Blob(["late photo"])));
  expect(result.current.seals).toEqual([]);
  expect(result.current.scanImages.photos).toEqual([]);
  expect(result.current.hasActivity).toBe(false);
  await act(async () => result.current.addSeal(seals[0]));
  expect(result.current.seals).toEqual(seals);
  expect(result.current.hasActivity).toBe(true);
  const beforePageHideAdd = result.current.addSeal;
  const beforePageHideActivity = result.current.markActivity;
  act(() => window.dispatchEvent(new Event("pagehide")));
  await act(async () => { beforePageHideActivity(); await beforePageHideAdd(seals[0]); });
  expect(result.current.hasActivity).toBe(false);
  expect(result.current.seals).toEqual([]);
  expect(result.current.results).toEqual([]);
  expect(result.current.textChecks.getSnapshot().pages).toEqual([]);
});

it("connects homepage scans to real signature verification and waits for every chunk", async () => {
  const content = Array.from({ length: 700 }, (_, i) => `Record ${i}: ${Math.imul(i + 17, 2654435761) >>> 0}.`).join("\n");
  const { seals } = await createQRedSeals({ content, privateKey, publicKey });
  expect(seals.length).toBeGreaterThan(1);
  renderCameraApp();
  expect(scanner.props.returnPayload).toBe(true);
  expect(scanner.props.collectSeals).toBe(true);
  expect(screen.queryByLabelText("Issuer public key")).toBeNull();
  expect(screen.getByLabelText("Open issuer public key file").closest("details").open).toBe(false);
  await scanSeals([seals[0]]);
  expect(await screen.findByRole("heading", { name: "INCOMPLETE", hidden: true })).toBeTruthy();
  expect(verificationView.props.verification.progress).toMatchObject({ collected: 1, total: seals.length, finished: false });
  selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  await scanSeals(seals.slice(1));
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  await waitFor(() => expect(verificationView.props.verification.progress.complete).toBe(true));
  expect(document.querySelector(".verification-result pre").textContent).toBe(content);

  selectKey("Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=");
  expect(await screen.findByRole("heading", { name: "INVALID", hidden: true })).toBeTruthy();
});

it("displays the signed timestamp of scanned seals and clears previous results", async () => {
  const timestamp = "2026-10-20T17:55:14.123Z";
  const { seals } = await createQRedSeals({ content: "Scanned document", timestamp, privateKey, publicKey });
  const { container } = renderCameraApp();
  await scanSeals(seals);
  selectKey(publicKey);
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  const signedTime = container.querySelector(".verification-result time");
  expect(signedTime.textContent).toBe(timestamp);
  expect(signedTime.getAttribute("datetime")).toBe(timestamp);
  expect(container.textContent).not.toContain("Claimed issuer");
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check", exact: true }));
  expect(container.querySelector(".verification-result time").textContent).toBe(timestamp);
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Seal authenticated", hidden: true })).toBeNull());
  expect(container.querySelector(".verification-result time")).toBeNull();
  expect(screen.getByLabelText("Open issuer public key file").closest("details").open).toBe(false);
  expect(screen.queryByRole("button", { name: "Return to document check", exact: true })).toBeNull();
});

it("keeps a normal QR visible without treating it as a verified document", async () => {
  renderCameraApp();
  await scanSeals(["https://example.org/ordinary"]);
  expect(screen.getByText("Unverified QR content: https://example.org/ordinary")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Seal authenticated", hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check", exact: true }));
  expect(screen.getByText("Unverified QR content: https://example.org/ordinary")).toBeTruthy();
});

it("displays recovered PDF pages in page order when scanned in reverse", async () => {
  const timestamp = "2026-10-20T17:55:14.123Z";
  const pages = await Promise.all([2, 1].map(pageNumber => createQRedSeals({
    content: `Document page ${pageNumber}`, timestamp, privateKey, publicKey,
    pageContext: { pageNumber, pageCount: 2, documentRoot: "a1".repeat(32) },
  })));
  renderCameraApp();
  await scanSeals(pages[0].seals);
  expect(await screen.findByText("Page 2 of 2")).toBeTruthy();
  selectKey(publicKey);
  await scanSeals(pages[1].seals);
  await waitFor(() => expect(screen.getAllByRole("heading", { name: "Seal authenticated", hidden: true })).toHaveLength(2));
  expect([...document.querySelectorAll(".verification-result pre")].map(item => item.textContent))
    .toEqual(["Document page 1", "Document page 2"]);
});

it("opens an issuer key locally and rechecks collected seals, preserving the key on invalid imports", async () => {
  const { seals } = await createQRedSeals({ content: "Saved issuer identity", privateKey, publicKey });
  renderCameraApp();
  await scanSeals([seals[0]]);
  expect(await screen.findByRole("heading", { name: "UNVERIFIED", hidden: true })).toBeTruthy();
  expect(document.getElementById("issuer-key-options").open).toBe(true);
  const requestsBefore = fetch.mock.calls.length;

  selectKey(publicKey);
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  selectKey("not a key", "qred-ed25519-private-key.txt");
  await screen.findByText(/Key import failed/);
  expect(screen.getByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  selectKey("Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=");
  expect(await screen.findByRole("heading", { name: "INVALID", hidden: true })).toBeTruthy();
  selectKey(publicKey);
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  expect(fetch.mock.calls.length).toBe(requestsBefore);
});

it.each([
  ["ML-DSA-44", "page"], ["ML-DSA-44", "bundle"],
  ["ML-DSA-65", "page"], ["ML-DSA-65", "bundle"],
])("requests an %s key for a %s even with a preloaded demo key", async (algorithm, transport) => {
  const demo = publicKey.replace(/=$/, "");
  fetch.mockResolvedValue({ ok: true, json: async () => ({ public_key: demo, source: "static-demo" }) });
  const keys = await generateSigningKeyPair(algorithm);
  const page = await createQRedSeals({ content: "Post-quantum delivery", ...keys,
    pageContext: { pageNumber: 1, pageCount: 1 } });
  const { seals } = transport === "page" ? page : await createDocumentBundle([page]);
  renderCameraApp();
  await waitFor(() => expect(verificationView.props.verification.publicKey).toBe(demo));
  const requests = fetch.mock.calls.length;
  await scanSeals(seals);
  await screen.findByRole("heading", { name: "UNVERIFIED", hidden: true });
  expect(document.getElementById("issuer-key-options").open).toBe(true);
  // Explicit selection of the same incompatible key is a failed verification.
  selectKey(demo);
  await screen.findByRole("heading", { name: "INVALID", hidden: true });
  selectKey(keys.publicKey);
  await screen.findByRole("heading", { name: "Seal authenticated", hidden: true });
  expect(screen.getByText(`Signature algorithm: ${algorithm}`)).toBeTruthy();
  expect(fetch.mock.calls.length).toBe(requests);
});

it("verifies with a recognized private file locally and retains only its public key", async () => {
  const { seals } = await createQRedSeals({ content: "Private file selected by mistake", privateKey, publicKey });
  renderCameraApp();
  await scanSeals(seals);
  expect(await screen.findByRole("heading", { name: "UNVERIFIED", hidden: true })).toBeTruthy();
  const requestsBefore = fetch.mock.calls.length;
  const persist = vi.spyOn(Storage.prototype, "setItem");

  selectKey(privateKey, "qred-ed25519-private-key (1).txt");
  await screen.findByText("Private key recognized. Using its public key to check collected seals.");
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  expect(verificationView.props.verification.publicKey).toBe(publicKey.replace(/=$/, ""));
  expect(document.body.textContent).not.toContain(privateKey.replace(/=$/, ""));
  expect(persist).not.toHaveBeenCalled();
  expect(fetch.mock.calls.length).toBe(requestsBefore);

  selectKey("Eia2iJ9vDsWocr42GjIagNI0cOVVjy8F2l-6_QgMCdI=", "qred-ed25519-private-key.txt");
  expect(await screen.findByRole("heading", { name: "INVALID", hidden: true })).toBeTruthy();
});

it("never retries a public file as a private seed to authenticate a forged seal", async () => {
  // An attacker can use the issuer's publicly known bytes as a different seed.
  const { seals } = await createQRedSeals({ content: "Forged issuer document", privateKey: publicKey });
  renderCameraApp();
  await scanSeals(seals);
  selectKey(publicKey, "qred-ed25519-public-key.txt");
  expect(await screen.findByRole("heading", { name: "INVALID", hidden: true })).toBeTruthy();
  expect(verificationView.props.verification.publicKey).toBe(publicKey.replace(/=$/, ""));
  expect(screen.queryByText(/Private key recognized/)).toBeNull();
});

it("ignores a private key import that completes after the document check is cleared", async () => {
  const { seals } = await createQRedSeals({ content: "Cleared private key import", privateKey, publicKey });
  renderCameraApp();
  await scanSeals(seals);
  let finishReading;
  const reading = new Promise(resolve => { finishReading = resolve; });
  fireEvent.change(screen.getByLabelText("Open issuer public key file"), {
    target: { files: [{ name: "qred-ed25519-private-key.txt", size: privateKey.length, text: () => reading }] },
  });
  await screen.findByText("Reading key on this device...");
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  await act(async () => { finishReading(privateKey); await reading; });
  await scanSeals(seals);
  expect(await screen.findByRole("heading", { name: "UNVERIFIED", hidden: true })).toBeTruthy();
  expect(verificationView.props.verification.publicKey).toBe("");
  expect(screen.queryByText(/Private key recognized/)).toBeNull();
  expect(screen.getByLabelText("Open issuer public key file").disabled).toBe(false);
});

it.each(Object.keys(AUTH_PROVIDERS))("verifies %s seals offline without asking for an issuer key, including multipart scans", async provider => {
  const content = "Synthetic Google document. ".repeat(180).trimEnd();
  const metadata = { pdf: false, key_id: "da522162396ab2d0", timestamp: "2026-10-20T12:00:00Z",
    identity: { provider, email: "alice@gmail.com", subject: "123", name: "Alice", name_source: provider } };
  const signature = await signAsync(attestationMessage(metadata, await pageCommitment(metadata, content)), decodeBase64Url(privateKey));
  const { seals } = await createQRedSeals({ content, encodingStrategy: "plaintext",
    attestation: { ...metadata, public_key: publicKey.replace(/=$/, ""), signature: encodeBase64Url(signature) } });
  expect(seals.length).toBeGreaterThan(1);
  renderCameraApp();
  await scanSeals([seals.at(-1)]);
  expect(await screen.findByRole("heading", { name: "INCOMPLETE", hidden: true })).toBeTruthy();
  expect(screen.getByLabelText("Open issuer public key file").closest("details").open).toBe(false);
  await scanSeals(seals.slice(0, -1));
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  const signer = screen.getByRole("region", { name: "Signer information" });
  expect(signer.closest("details")).toBeNull();
  expect(signer.textContent).toContain(authProvider(provider).label);
  expect(signer.textContent).toContain("Account attestation signed by Example Accounts (accounts.example).");
  expect(within(signer).getByText(metadata.identity.email)).toBeTruthy();
  expect(within(signer).getByText(metadata.identity.name)).toBeTruthy();
  expect(signer.textContent).toMatch(/profile/i);
  expect(signer.textContent).toMatch(/choose their own display name/i);
  expect(within(signer).getByRole("group", { name: "Do you recognize this email address?" })
    .getAttribute("aria-describedby")).toBe(within(signer).getByText(metadata.identity.email).id);
  expect(within(signer).getAllByRole("radio", { checked: false })).toHaveLength(3);
  expect(signer.querySelector("time").dateTime).toBe(new Date(metadata.timestamp).toISOString());
  expect(signer.textContent.includes("QRed did not separately verify control of this mailbox")).toBe(provider !== "google");
  const details = within(document.querySelector(".verification-result"));
  expect(details.getByText("Account attestation signed by Example Accounts (accounts.example).")).toBeTruthy();
  expect(details.getByText("Account authenticated through " + authProvider(provider).label + ": alice@gmail.com", { exact: false })).toBeTruthy();
  expect(Boolean(details.queryByText(/QRed did not separately verify control of that mailbox/))).toBe(provider !== "google");
  expect(screen.queryByLabelText("Issuer public key")).toBeNull();
  expect(screen.getByLabelText("Open issuer public key file").closest("details").open).toBe(false);
});

it("retains scan frames by their signed page IDs and clears them with the collection", async () => {
  const pages = await Promise.all([2, 1].map(pageNumber => createQRedSeals({
    content: `Photo page ${pageNumber}`, privateKey, publicKey, timestamp: "2026-10-22T12:00:00Z",
    pageContext: { pageNumber, pageCount: 2, documentRoot: "b2".repeat(32) },
  })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["frame"], { type: "image/png" })));
  const canvas = document.createElement("canvas"); canvas.width = 400; canvas.height = 600;
  const { result } = renderHook(useSealVerification);
  await act(async () => {
    result.current.setPublicKey(publicKey);
    pages.forEach(page => result.current.addSeal(page.seals[0], canvas));
  });
  await waitFor(() => expect(result.current.progress.complete).toBe(true));
  expect(result.current.scanImages.photos.map(image => image.documentId)).toEqual(pages.map(page => decodeSeal(page.seals[0]).document_id));
  expect(result.current.results.map(page => page.page_number)).toEqual([1, 2]);
  act(() => result.current.clear());
  expect(result.current.scanImages.photos).toEqual([]);
});

it("does not collect an uploaded image that finishes opening after the user clears scans", async () => {
  let opened;
  vi.stubGlobal("Image", class { decode() { return new Promise(resolve => { opened = resolve; }); } });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:pending-qr-image"; }
    static revokeObjectURL() {}
  });
  renderFilesApp();
  choosePhoto([new File(["synthetic"], "qr.png", { type: "image/png" })]);
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  await act(async () => opened());
  expect(screen.queryByText(/No QR code found/)).toBeNull();
  expect(verificationView.props.verification.progress).toBeNull();
});

it("returns to an unfinished photo and retains its no-seal result until Finish & clear", async () => {
  let pending;
  vi.mocked(scanPhotoInWorker).mockImplementation((_image, options) => new Promise(resolve => {
    pending = { ...options, resolve };
  }));
  vi.stubGlobal("Image", class {
    naturalWidth = 20; naturalHeight = 30;
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:unfinished-photo"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }),
  });
  renderFilesApp();
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new File(["synthetic"], "page.png", { type: "image/png" })] },
  });
  await waitFor(() => expect(pending).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check", exact: true }));
  expect(screen.getByRole("button", { name: "Cancel photo scan" })).toBeTruthy();
  expect(document.querySelectorAll(".verification-result")).toHaveLength(0);
  expect(pending.signal.aborted).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  await act(async () => pending.resolve({ status: "feedback", message: "No readable seal found. Try another photo." }));
  expect(screen.getByRole("heading", { name: "Check document", exact: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Return to document check", exact: true }));
  const status = screen.getByText(/^No readable seal found\. Try another photo\./);
  expect(status.textContent).toContain("Selected photo: 20 × 30");
  expect(screen.queryByRole("button", { name: "Cancel photo scan" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  expect(screen.queryByRole("button", { name: "Return to document check", exact: true })).toBeNull();
  expect(status.isConnected).toBe(false);
});

it.each(["cancel", "clear", "replace"])("discards a pending photo result after %s and can read another photo", async reason => {
  const pending = [];
  vi.mocked(scanPhotoInWorker).mockImplementation((image, options) => new Promise(resolve => pending.push({ resolve, ...options })));
  vi.stubGlobal("Image", class {
    naturalWidth = 20; naturalHeight = 30;
    decode() { return Promise.resolve(); }
  });
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:pending-photo"; }
    static revokeObjectURL(url) { revoke(url); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }),
  });
  renderFilesApp();
  const choose = () => choosePhoto([new File(["synthetic"], "page.png", { type: "image/png" })]);
  choose();
  await waitFor(() => expect(pending).toHaveLength(1));
  expect(screen.getByText(/Reading photo…/)).toBeTruthy();
  act(() => pending[0].onStage({ stage: "page-aligned", elapsedMs: 2600 }));
  expect(screen.getByText("Checking page layouts…")).toBeTruthy();
  expect(screen.getByRole("progressbar", { name: "Photo seal scan" }).hasAttribute("value")).toBe(false);
  if (reason === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel photo scan" }));
  if (reason === "clear") fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  choose();
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal.aborted).toBe(true);
  act(() => pending[0].onStage({ stage: "general-qr", elapsedMs: 7000 }));
  expect(screen.queryByText("Trying other QR reads…")).toBeNull();
  expect(screen.getByText(/Reading photo…/)).toBeTruthy();
  await act(async () => pending[0].resolve({ status: "found", text: "stale content" }));
  expect(screen.queryByText(/stale content/)).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel photo scan" })).toBeTruthy();
  await act(async () => pending[1].resolve({ status: "found", text: "new photo" }));
  expect(screen.getByText("Unverified QR content: new photo")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel photo scan" })).toBeNull();
  expect(screen.queryByRole("progressbar", { name: "Photo seal scan" })).toBeNull();
  expect(revoke).toHaveBeenCalledTimes(2);
});


it("collects all four signed chunks from one uploaded page photograph", async () => {
  // QRed signs canonicalized text (which trims the trailing space).
  const content = "Entire printed page photo: one image, four watermark chunks. ".repeat(70).trimEnd();
  const { seals } = await createQRedSeals({
    content, privateKey, publicKey, encodingStrategy: "plaintext",
    timestamp: "2026-10-31T12:00:00Z",
    pageContext: { pageNumber: 1, pageCount: 1 },
    preferFourQrPage: true,
  });
  expect(seals).toHaveLength(4);
  vi.mocked(scanPhotoInWorker).mockResolvedValueOnce({ status: "found-multiple", texts: seals });
  vi.stubGlobal("Image", class {
    naturalWidth = 600;
    naturalHeight = 800;
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:synthetic-quad-page"; }
    static revokeObjectURL() {}
  });
  const copiedPhotos = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect() {},
    drawImage(source) {
      if (source instanceof HTMLCanvasElement) copiedPhotos.push({ source, width: source.width, height: source.height });
    },
    getImageData() {
      return { data: new Uint8ClampedArray(600 * 800 * 4).fill(255),
        width: 600, height: 800 };
    },
  });
  let finishPhoto;
  const photo = new Blob(["one-page"], { type: "image/png" });
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => { finishPhoto = () => callback(photo); });
  vi.spyOn(photoOcr, "createPhotoOcrReader").mockReturnValue({
    prepare: vi.fn().mockResolvedValue(), dispose: vi.fn(), read: vi.fn().mockResolvedValue([]),
  });
  vi.spyOn(photoOcr, "openPagePhoto").mockResolvedValue({ width: 600, height: 800 });
  renderFilesApp();
  choosePhoto([new File(["synthetic"], "whole-page.png", { type: "image/png" })]);
  // A photographed sheet can contain four adjacent chunks: recover all of
  // them from this upload and retain one original page for later comparison.
  // Its pixels must be copied before the scan canvas is released in finally.
  await waitFor(() => expect(encode).toHaveBeenCalledOnce());
  expect(copiedPhotos).toHaveLength(1);
  expect(copiedPhotos[0]).toMatchObject({ width: 600, height: 800 });
  expect(copiedPhotos[0].source).toMatchObject({ width: 0, height: 0 });
  expect(verificationView.props.verification.scanImages.photos).toHaveLength(0);
  await act(async () => finishPhoto());
  expect(verificationView.props.verification.scanImages.photos).toHaveLength(1);
  expect(verificationView.props.verification.scanImages.photos[0].file).toBe(photo);
  // QRed displays the local-key picker only after a QRed v3 seal is
  // collected. The previous test tried to open it before uploading a seal.
  await screen.findByLabelText("Open issuer public key file");
  selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
  await waitFor(() => expect(verificationView.props.verification.progress).toMatchObject({
    collected: 4, total: 4, finished: true,
  }));
  expect(screen.getAllByText("Page 1 of 1").length).toBeGreaterThan(0);
  expect(document.querySelector(".verification-result pre").textContent).toBe(content);
});

it("retains partial uploaded seals, shows the timeout, and can finish from another photo", async () => {
  const { seals } = await createQRedSeals({ content: "A".repeat(3000), encodingStrategy: "plaintext",
    timestamp: "2026-11-04T12:00:00Z", privateKey, publicKey });
  expect(seals).toHaveLength(2);
  const message = "The photo scan reached its time limit. Choose a clearer photo.";
  vi.mocked(scanPhotoInWorker)
    .mockResolvedValueOnce({ status: "found-multiple", texts: [seals[0]], timedOut: true, message })
    .mockResolvedValueOnce({ status: "found", text: seals[1] });
  vi.stubGlobal("Image", class {
    naturalWidth = 20; naturalHeight = 30;
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:partial-photo"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback =>
    callback(new Blob(["page"], { type: "image/png" })));
  renderFilesApp();
  const choose = () => choosePhoto([new File(["synthetic"], "page.png", { type: "image/png" })]);
  choose();
  const feedback = await screen.findByText(text => text.startsWith(message));
  // A timed-out scan can still collect useful chunks. Collection clears
  // notices, so the timeout message must be published after those chunks.
  expect(feedback.textContent).toContain("Selected photo: 20 × 30");
  await waitFor(() => expect(verificationView.props.verification.progress).toMatchObject({ collected: 1, total: 2, finished: false }));
  expect(screen.queryByRole("button", { name: "Cancel photo scan" })).toBeNull();
  choose();
  await waitFor(() => expect(verificationView.props.verification.progress).toMatchObject({ collected: 2, total: 2, finished: true }));
  expect(screen.queryByText(text => text.startsWith(message))).toBeNull();
});

it.each([[6000, 8000, 3000, 4000], [4032, 3024, 4000, 3000], [600, 800, 600, 800]])(
  "bounds the homepage selected %i×%i photo to %i×%i without rejecting small QR images",
  async (width, height, workingWidth, workingHeight) => {
    const photo = { naturalWidth: width, naturalHeight: height, decode: () => Promise.resolve(), src: "" };
    vi.stubGlobal("Image", vi.fn(function () { return photo; }));
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL() { return "blob:selected-photo"; }
      static revokeObjectURL(url) { revoke(url); }
    });
    const drawImage = vi.fn(), getImageData = vi.fn((_x, _y, width, height) => ({
      data: new Uint8ClampedArray(4), width, height,
    }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage, getImageData });
    vi.mocked(scanPhotoInWorker).mockResolvedValue({ status: "feedback", message: "No readable seal found." });
    renderCameraApp();
    const input = screen.getByLabelText("Choose QR image");
    const click = vi.spyOn(input, "click");
    // The homepage camera button selects this same file input, rather than
    // a second route that could silently retain the old full-size decoder.
    act(() => scanner.props.onChoosePhoto(false));
    expect(click).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { files: [new File(["synthetic"], "page.png", { type: "image/png" })] } });
    await waitFor(() => expect(scanPhotoInWorker).toHaveBeenCalledOnce());
    const [pixels, options] = vi.mocked(scanPhotoInWorker).mock.calls[0];
    // Gallery photos, Downloads and ordinary small QR images share this
    // bounded decoder; only camera captures require a full-page resolution.
    expect(pixels).toMatchObject({ width: workingWidth, height: workingHeight });
    expect(pixels.width * pixels.height).toBeLessThanOrEqual(12_000_000);
    expect(options).toMatchObject({ returnPayload: true, signal: expect.any(AbortSignal) });
    expect(drawImage).toHaveBeenCalledWith(photo, 0, 0, workingWidth, workingHeight);
    expect(getImageData).toHaveBeenCalledWith(0, 0, workingWidth, workingHeight);
    const notice = await screen.findByText(text => text.startsWith("No readable seal found."));
    expect(notice.textContent).toContain(`Selected photo: ${workingWidth} × ${workingHeight}`);
    expect(notice.textContent).toContain("prepared in ");
    if (width !== workingWidth) expect(notice.textContent).toContain(`from ${width} × ${height}`);
    expect(notice.textContent).not.toContain("Camera photo");
    expect(photo.src).toBe("");
    expect(revoke).toHaveBeenCalledWith("blob:selected-photo");
  });

it.each(["cancel", "clear", "replace"])("releases a selected photo still opening after %s without waiting for it", async reason => {
  const photos = [];
  vi.stubGlobal("Image", vi.fn(function () {
    const photo = { naturalWidth: 6000, naturalHeight: 8000, src: "",
      decode: () => new Promise(resolve => { photo.finish = resolve; }) };
    photos.push(photo);
    return photo;
  }));
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return `blob:opening-${photos.length + 1}`; }
    static revokeObjectURL(url) { revoke(url); }
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage });
  renderFilesApp();
  const choose = () => choosePhoto([new File(["synthetic"], "page.png", { type: "image/png" })]);
  choose();
  if (reason === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel photo scan" }));
  else if (reason === "clear") fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  else choose();
  await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
  expect(photos[0].src).toBe("");
  expect(scanPhotoInWorker).not.toHaveBeenCalled();
  await act(async () => photos[0].finish());
  expect(drawImage).not.toHaveBeenCalled();
  expect(scanPhotoInWorker).not.toHaveBeenCalled();
  if (reason === "replace") expect(screen.getByRole("button", { name: "Cancel photo scan" })).toBeTruthy();
});

it.each([[0, 800], [10000, 10000]])("rejects an invalid %i×%i selected image before allocating decoder pixels", async (width, height) => {
  vi.stubGlobal("Image", class {
    naturalWidth = width; naturalHeight = height;
    decode() { return Promise.resolve(); }
  });
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:invalid-photo"; }
    static revokeObjectURL(url) { revoke(url); }
  });
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  renderFilesApp();
  choosePhoto([new File(["synthetic"], "page.png", { type: "image/png" })]);
  await screen.findByText("This photo could not be opened at a usable size. Choose another photo.");
  expect(context).not.toHaveBeenCalled();
  expect(scanPhotoInWorker).not.toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledWith("blob:invalid-photo");
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check", exact: true }));
  expect(screen.getByText("This photo could not be opened at a usable size. Choose another photo.")).toBeTruthy();
});


it("prominently warns when a current cover is followed by older results, while authenticating each seal", async () => {
  const timestamp = "2026-11-04T12:00:00.000Z";
  const makePage = (pageNumber, documentRoot, content) => createQRedSeals({
    privateKey, publicKey, timestamp, content,
    pageContext: { pageNumber, pageCount: 2, documentRoot },
  });
  const cover = await makePage(1, "a1".repeat(32), "Current cover letter");
  const currentResults = await makePage(2, "a1".repeat(32), "Current results");
  const oldResults = await makePage(2, "b2".repeat(32), "Older results");
  renderCameraApp();
  await scanSeals(cover.seals);
  selectKey(publicKey);
  await scanSeals(oldResults.seals);
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("Mixed document pages");
  expect(warning.textContent).toContain("cover and remaining pages");
  expect(warning.closest("details")).toBeNull();
  expect(verificationView.props.verification.progress).toMatchObject({ complete: false, finished: false, pagesCollected: 1 });
  expect(screen.getByText(/Other pages have not been checked/)).toBeTruthy();
  expect(screen.getAllByRole("heading", { name: "Seal authenticated", hidden: true })).toHaveLength(2);
  expect(document.querySelector(".collection-progress").textContent).not.toContain("All 2 pages collected");

  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await scanSeals([...cover.seals, ...currentResults.seals]);
  await waitFor(() => expect(verificationView.props.verification.progress.complete).toBe(true));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/Other pages have not been checked/)).toBeNull();
});

it.each([["download", "application/pdf"], ["SEALED.PDF", ""]])(
  "routes a unified File selection (%s, %s) through PDF scanning and real seal verification",
  async (name, type) => {
    const { seals } = await createQRedSeals({ content: "Selected PDF record", privateKey, publicKey });
    vi.mocked(scanPdfSeals).mockImplementation(async (_file, options) => {
      await options.onSeal(seals[0]);
      return { sealCount: 1, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] };
    });
    render(<App />);
    const input = screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc");
    const open = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "File", exact: true }));
    expect(open).toHaveBeenCalledOnce();
    const file = new NodeFile(["%PDF-1.4"], name, { type });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(scanPdfSeals).toHaveBeenCalledOnce());
    expect(scanPdfSeals).toHaveBeenCalledWith(expect.objectContaining({ type: "application/pdf", size: file.size }), expect.objectContaining({
      signal: expect.any(AbortSignal), onSeal: expect.any(Function), onOriginalPage: expect.any(Function),
    }));
    expect(window.location.hash).toBe("#/check");
    expect(input.closest("details").open).toBe(true);
    expect(await screen.findByText("Found 1 QRed seal across 1 of 1 PDF pages.")).toBeTruthy();
    expect(verificationView.props.verification.seals).toEqual(seals);
    selectKey(publicKey);
    expect(await screen.findByRole("heading", { name: "Seal authenticated", hidden: true })).toBeTruthy();
    expect(scanPhotoInWorker).not.toHaveBeenCalled();
    expect(readScanPhotoZip).not.toHaveBeenCalled();
  });

it("preserves PDF page bounds through file capture and text review, then clears them on a photo retake", async () => {
  const content = "Selected PDF record";
  const { seals } = await createQRedSeals({ content, privateKey, publicKey });
  const reader = { prepare: vi.fn().mockResolvedValue(), dispose: vi.fn(),
    read: vi.fn().mockResolvedValue([{ text: content, confidence: 99, bbox: { x0: 1, y0: 1, x1: 19, y1: 10 } }]) };
  vi.spyOn(photoOcr, "createPhotoOcrReader").mockReturnValue(reader);
  vi.spyOn(photoOcr, "openPagePhoto").mockImplementation(async () => ({ width: 20, height: 30 }));
  vi.spyOn(pdfPhotos, "renderPdfPagePhoto").mockResolvedValue(new Blob(["rendered page"], { type: "image/png" }));
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:pdf-page"; }
    static revokeObjectURL() {}
  });
  vi.stubGlobal("ImageData", class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData() {}, fillRect() {}, drawImage() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["rendered page"], { type: "image/png" })));
  vi.mocked(scanPdfSeals).mockImplementation(async (_file, options) => {
    await options.onSeal(seals[0], { width: 20, height: 30, data: new Uint8ClampedArray(20 * 30 * 4) }, { pdfPageNumber: 1 });
    return { sealCount: 1, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] };
  });
  renderFilesApp();
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new NodeFile(["%PDF-1.4"], "page.pdf", { type: "application/pdf" })] },
  });
  await screen.findByText("Found 1 QRed seal across 1 of 1 PDF pages.");
  selectKey(publicKey);
  await waitFor(() => expect(reader.read).toHaveBeenCalledOnce());
  expect(reader.read.mock.calls[0][2].pdfPage).toBe(true);
  const verification = verificationView.props.verification;
  await act(async () => verification.replacePhoto(verification.results[0].document_id,
    new Blob(["camera retake"], { type: "image/png" })));
  await waitFor(() => expect(reader.read).toHaveBeenCalledTimes(2));
  expect(reader.read.mock.calls[1][2].pdfPage).not.toBe(true);
});

it("replaces a photo collection with an exact PDF, skips OCR, and revokes proof for a retake or empty replacement", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const reader = { prepare: vi.fn().mockResolvedValue(), dispose: vi.fn(), read: vi.fn().mockResolvedValue([
    { text: "Friday", confidence: 99, bbox: { x0: 1, y0: 1, x1: 19, y1: 10 } },
  ]) };
  vi.spyOn(photoOcr, "createPhotoOcrReader").mockReturnValue(reader);
  vi.spyOn(photoOcr, "openPagePhoto").mockResolvedValue({ width: 20, height: 30 });
  vi.spyOn(pdfPhotos, "renderPdfPagePhoto").mockResolvedValue(new NodeBlob(["preview"], { type: "image/png" }));
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:exact-preview"; }
    static revokeObjectURL() {}
  });
  const previous = await createQRedSeals({ content: "Previous photo", privateKey, publicKey });
  const record = await createQRedSeals({ content: "Friday", privateKey, publicKey,
    pageContext: { pageNumber: 1, pageCount: 1, documentRoot: "ab".repeat(32) } });
  const pdf = await PDFDocument.create(); pdf.addPage([300, 400]).drawText("Friday");
  const received = await attachFinalPdfReceipt(await pdf.save(), { privateKey, publicKey,
    verifiedPages: await verifySealCollection(record.seals, publicKey) });
  const file = new NodeFile([await received.arrayBuffer()], "exact.pdf", { type: "application/pdf" });
  vi.mocked(scanPdfSeals).mockImplementation(async (_file, options) => {
    await options.onSeal(record.seals[0], { width: 20, height: 30 }, { pdfPageNumber: 1 });
    return { sealCount: 1, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] };
  });
  renderFilesApp(); selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  await act(async () => verificationView.props.verification.addSeal(previous.seals[0]));
  expect(verificationView.props.verification.results[0].content).toBe("Previous photo");
  const oldCapture = verificationView.props.verification.addSeal;
  const oldRetake = verificationView.props.verification.replacePhoto;
  const input = screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc");
  fireEvent.change(input, { target: { files: [file] } });
  expect(verificationView.props.verification.results).toEqual([]);
  await screen.findByRole("heading", { name: "Exact sealed PDF — unchanged" });
  await screen.findByAltText("Authenticated PDF page 1 of 1");
  expect(screen.getAllByRole("button", { name: "Finish & clear", exact: true })).toHaveLength(1);
  expect(verificationView.props.verification.progress.message).toBe("All QR seals collected.");
  expect(document.querySelector(".collection-progress").textContent).toBe("All QR seals collected.");
  expect(verificationView.props.verification.results.map(page => page.content)).toEqual(["Friday"]);
  expect(reader.prepare).not.toHaveBeenCalled(); expect(reader.read).not.toHaveBeenCalled();
  expect(document.querySelector(".photo-differences")).toBeNull();
  await act(async () => {
    await oldCapture(previous.seals[0], { width: 20, height: 30 });
    oldRetake(decodeSeal(previous.seals[0]).document_id, new NodeBlob(["stale retake"]));
  });
  expect(screen.getByRole("heading", { name: "Exact sealed PDF — unchanged" })).toBeTruthy();
  expect(verificationView.props.verification.results.map(page => page.content)).toEqual(["Friday"]);
  await act(async () => verificationView.props.verification.replacePhoto(
    verificationView.props.verification.results[0].document_id, new NodeBlob(["new camera pixels"])));
  expect(screen.queryByRole("heading", { name: "Exact sealed PDF — unchanged" })).toBeNull();
  expect(document.querySelector(".collection-progress").textContent).toBe("All QR seals collected.");
  await waitFor(() => expect(reader.read).toHaveBeenCalledOnce());
  reader.read.mockClear(); reader.prepare.mockClear();
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole("heading", { name: "Exact sealed PDF — unchanged" });
  expect(reader.read).not.toHaveBeenCalled();
  vi.mocked(scanPdfSeals).mockResolvedValueOnce({ sealCount: 0, pagesWithSeals: 0, pageCount: 1, missingPages: [1], failedPages: [] });
  fireEvent.change(input, { target: { files: [new NodeFile(["%PDF-1.4"], "no-seals.pdf", { type: "application/pdf" })] } });
  expect(screen.queryByRole("heading", { name: "Exact sealed PDF — unchanged" })).toBeNull();
  await screen.findByText(/Found 0 QRed seals/);
  expect(verificationView.props.verification.results).toEqual([]);
  expect(verificationView.props.verification.scanImages.photos).toEqual([]);
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole("heading", { name: "Exact sealed PDF — unchanged" });
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear", exact: true }));
  expect(verificationView.props.verification.pdfFileCheck.hasSource()).toBe(false);
  expect(verificationView.props.verification.pdfCheck.proof).toBeNull();
  expect(verificationView.props.verification.results).toEqual([]);
  expect(verificationView.props.verification.textChecks.getSnapshot().pages).toEqual([]);
});

it("aborts a pending photo when a PDF replaces its source and ignores its late result and progress", async () => {
  const previous = await createQRedSeals({ content: "Late photo", privateKey, publicKey });
  const replacement = await createQRedSeals({ content: "Replacement PDF", privateKey, publicKey });
  let pending, photoCanvas;
  vi.mocked(scanPhotoInWorker).mockImplementation((_image, options) => new Promise(resolve => {
    pending = { ...options, resolve };
  }));
  vi.stubGlobal("Image", class {
    naturalWidth = 20; naturalHeight = 30;
    decode() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:replaced-photo"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    photoCanvas = this;
    return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }) };
  });
  vi.mocked(scanPdfSeals).mockImplementation(async (_file, options) => {
    await options.onSeal(replacement.seals[0]);
    return { sealCount: 1, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] };
  });
  renderFilesApp();
  selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  choosePhoto([new File(["synthetic"], "slow.png", { type: "image/png" })]);
  await waitFor(() => expect(pending).toBeTruthy());
  const session = verificationView.props.verification.session;
  const sourceEpoch = verificationView.props.verification.sourceEpoch;
  expect(photoCanvas).toMatchObject({ width: 20, height: 30 });
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new NodeFile(["%PDF-1.4"], "replacement.pdf", { type: "application/pdf" })] },
  });
  // A PDF replaces the source without clearing the document session. The
  // source epoch must abort and invalidate a photo still owned by that session.
  expect(verificationView.props.verification.session).toBe(session);
  expect(verificationView.props.verification.sourceEpoch).toBeGreaterThan(sourceEpoch);
  expect(pending.signal.aborted).toBe(true);
  await screen.findByText("Found 1 QRed seal across 1 of 1 PDF pages.");
  act(() => pending.onStage({ stage: "general-qr", elapsedMs: 7000 }));
  expect(screen.queryByText("Trying other QR reads…")).toBeNull();
  await act(async () => pending.resolve({ status: "found", text: previous.seals[0], timedOut: true, message: "Stale photo timeout" }));
  expect(verificationView.props.verification.seals).toEqual(replacement.seals);
  expect(verificationView.props.verification.results.map(page => page.content)).toEqual(["Replacement PDF"]);
  expect(verificationView.props.verification.scanImages.photos).toEqual([]);
  expect(screen.queryByText(/Stale photo timeout/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel photo scan" })).toBeNull();
  expect(screen.queryByRole("progressbar", { name: "Photo seal scan" })).toBeNull();
  expect(photoCanvas).toMatchObject({ width: 0, height: 0 });
});

it("resumes a pending PDF and discards its buffered pieces when reading is stopped", async () => {
  const { seals } = await createQRedSeals({ content: "A".repeat(3000), encodingStrategy: "plaintext", privateKey, publicKey });
  expect(seals.length).toBeGreaterThan(1);
  let pending;
  vi.mocked(scanPdfSeals).mockImplementation((_file, options) => new Promise(resolve => { pending = { ...options, resolve }; }));
  renderFilesApp();
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new NodeFile(["%PDF-1.4"], "slow.pdf", { type: "application/pdf" })] },
  });
  await waitFor(() => expect(pending).toBeTruthy());
  expect(verificationView.props.verification.seals).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check" }));
  const status = screen.getByText("Opening PDF on this device…");
  expect(status.closest("details")).toBeNull();
  const stop = screen.getByRole("button", { name: "Stop reading PDF" });
  expect(stop.closest("details")).toBeNull();
  await act(async () => pending.onSeal(seals[0]));
  fireEvent.click(stop);
  expect(pending.signal.aborted).toBe(true);
  expect(verificationView.props.verification.seals).toEqual([]);
  await expect(pending.onSeal(seals[1])).rejects.toMatchObject({ name: "AbortError" });
  await act(async () => pending.resolve({ sealCount: 2, pagesWithSeals: 1, pageCount: 1, missingPages: [], failedPages: [] }));
  expect(screen.getByText("PDF checking stopped. No results from this upload were retained.")).toBeTruthy();
  expect(verificationView.props.verification.seals).toEqual([]);
  expect(screen.queryByRole("button", { name: "Stop reading PDF" })).toBeNull();
});

it("keeps the selected paper available for mdoc comparison after a key change", async () => {
  vi.mocked(scanPdfSeals).mockResolvedValue({ sealCount: 0, pagesWithSeals: 0, pageCount: 1, missingPages: [1], failedPages: [] });
  renderFilesApp();
  const file = new NodeFile(["%PDF-1.4"], "plain.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Open PDF to verify"), { target: { files: [file] } });
  await screen.findByText(/Found 0 QRed seals/);
  const paperInput = () => screen.queryByLabelText("Compare this paper with an mdoc");
  expect(paperInput()).toBeTruthy();
  selectKey(publicKey);
  await screen.findByText(/Public key opened/);
  await screen.findByText(/Found 0 QRed seals/);
  expect(verificationView.props.verification.paperCandidate).toBe(file);
  expect(paperInput()).toBeTruthy();
  expect(scanPdfSeals).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  expect(paperInput()).toBeNull();
});

it.each(["no seals", "read error"])("finishes an inactive PDF with %s without changing route or focus and keeps its result reachable", async outcome => {
  let finish, fail;
  vi.mocked(scanPdfSeals).mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  renderFilesApp();
  fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), {
    target: { files: [new NodeFile(["%PDF-1.4"], "empty.pdf", { type: "application/pdf" })] },
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "About QRed" }));
  const about = screen.getByRole("heading", { name: "What is QRed?" });
  expect(document.activeElement).toBe(about);
  await act(async () => {
    if (outcome === "read error") fail(new Error("The selected PDF could not be decoded."));
    else finish({ sealCount: 0, pagesWithSeals: 0, pageCount: 1, missingPages: [1], failedPages: [] });
  });
  expect(window.location.hash).toBe("#/about");
  expect(document.activeElement).toBe(about);
  fireEvent.click(screen.getByRole("button", { name: "QRed home" }));
  fireEvent.click(screen.getByRole("button", { name: "Return to document check" }));
  const message = outcome === "read error" ? "Could not read PDF seals: The selected PDF could not be decoded."
    : "Found 0 QRed seals across 0 of 1 PDF pages. No readable seal on PDF page(s): 1.";
  const status = screen.getByText(message);
  expect(status.closest("details")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop reading PDF" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Finish & clear" }));
  expect(screen.getByRole("heading", { name: "Check document", exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Return to document check", exact: true })).toBeNull();
  expect(screen.queryByText(message)).toBeNull();
});

it.each([["page.png", "image/png"], ["QRed-scan-photo.zip", "application/zip"]])(
  "keeps a unified File selection of %s on the photo/scan ZIP path",
  async (name, type) => {
    vi.stubGlobal("Image", class {
      naturalWidth = 20; naturalHeight = 30;
      decode() { return Promise.resolve(); }
    });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL() { return "blob:selected-file"; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(20 * 30 * 4), width: 20, height: 30 }),
    });
    vi.mocked(readScanPhotoZip).mockResolvedValue(new File(["photo"], "exposure-01.png", { type: "image/png" }));
    vi.mocked(scanPhotoInWorker).mockResolvedValue({ status: "found", text: "selected photo content" });
    renderFilesApp();
    const file = new File(["synthetic"], name, { type });
    fireEvent.change(screen.getByLabelText("Browse for a PDF, photo, scan ZIP, SMART Health Card or mdoc"), { target: { files: [file] } });
    expect(await screen.findByText("Unverified QR content: selected photo content")).toBeTruthy();
    expect(scanPhotoInWorker).toHaveBeenCalledOnce();
    expect(scanPdfSeals).not.toHaveBeenCalled();
    if (type === "application/zip") expect(readScanPhotoZip).toHaveBeenCalledWith(file, expect.any(AbortSignal));
    else expect(readScanPhotoZip).not.toHaveBeenCalled();
  });

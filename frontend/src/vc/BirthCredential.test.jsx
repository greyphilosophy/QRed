/* @vitest-environment jsdom */
import { createHash, generateKeyPairSync, sign, webcrypto } from "node:crypto";
import { Buffer } from "node:buffer";
import { encode } from "@digitalbazaar/cborld";
import { encode as base58 } from "base58-universal";
import { contexts } from "@digitalbazaar/credentials-context";
import { createCryptosuite } from "@digitalbazaar/ecdsa-xi-2023-cryptosuite";
import barcodeContext from "./barcodesContext.json";
import { CheqdEvidence } from "../external/CheqdSources.jsx";
import { readAccreditation } from "../external/accreditation.js";
import { lookupKeys, planLookup } from "../external/lookup.js";
import { saveAccreditation, useAccreditations } from "../external/savedAccreditations.js";
import { BirthCredential } from "./BirthCredential.jsx";
import { useBirthCredential } from "./useBirthCredential.js";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { scanQrImage } from "../qr/scanQrImage.js";
import { createQRedSeals } from "../qredSealer.js";
import { readFixture, paddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { SealVerification, useSealVerification } from "../SealVerification.jsx";
import * as verifier from "./verify.js";
import * as printedKeys from "./barcodeKeys.js";
import { legacyCard } from "./testSupport/printedLicense.js";

let text, gif;
beforeAll(async () => {
  gif = await loadImage(readFixture("w3c-birth-certificate", "example-1-qr.gif"));
  const { width, height } = gif;
  const ctx = createCanvas(width, height).getContext("2d");
  ctx.drawImage(gif, 0, 0);
  text = scanQrImage(ctx.getImageData(0, 0, width, height).data, width, height).data;
  expect(text).toMatch(/^VC1-R/);
});

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("copies the frame before the scanner releases it, even while the proof is pending", async () => {
  const { result } = renderHook(useSealVerification);
  const { width, height } = gif;
  const source = createCanvas(width, height);
  source.getContext("2d").drawImage(gif, 0, 0);
  const copy = createCanvas(width, height);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(copy.getContext("2d"));
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback =>
    callback(new Blob([copy.toBuffer("image/png")], { type: "image/png" })));
  await act(async () => {
    const pending = result.current.addSeal(text, source);
    source.width = source.height = 0;
    await pending;
  });
  expect(result.current.credential.frame.type).toBe("image/png");
  const pixels = copy.getContext("2d").getImageData(0, 0, width, height);
  expect(scanQrImage(pixels.data, width, height)?.data).toBe(text);
});

it("keeps issuer authority and revocation separate from a valid signature and the user's field decisions", async () => {
  const { result } = renderHook(useSealVerification);
  const view = render(<SealVerification verification={result.current} />);
  const requests = fetch.mock.calls.length;
  const persist = vi.spyOn(Storage.prototype, "setItem");
  await act(async () => result.current.addSeal(text));
  act(() => result.current.setScanning(false));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByText("Signature matches the key in this barcode.")).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  expect(screen.getByText("Check printed birth date")).toBeTruthy();
  expect(screen.queryByText("Seal details and recovered text")).toBeNull();
  expect(document.body.textContent).not.toContain(text);
  expect(result.current.seals).toEqual([]);
  expect(result.current.results).toEqual([]);

  const reading = () => within(view.container.querySelector(".review-reading"));
  const summary = () => fireEvent.click(screen.getByRole("button", { name: "Review summary" }));
  expect(reading().getByText("Date of birth")).toBeTruthy();
  expect(reading().getByText("2023-10-05")).toBeTruthy();
  fireEvent.click(reading().getByText("Difference found"));
  expect(reading().getByText("Name")).toBeTruthy();
  expect(reading().getByText("Tim Doe")).toBeTruthy();
  fireEvent.click(reading().getByText("No difference"));
  summary();
  expect(screen.getByText(/2 of 11 fields reviewed · 1 different/)).toBeTruthy();
  fireEvent.click(screen.getByText("Continue review"));
  fireEvent.click(screen.getByText("Previous"));
  fireEvent.click(screen.getByText("Previous"));
  expect(reading().getByText("Difference found").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(reading().getByText("Can't tell"));
  summary();
  expect(screen.getByText(/2 of 11 fields reviewed · 0 different · 1 uncertain/)).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(fetch.mock.calls).toHaveLength(requests);
  expect(persist).not.toHaveBeenCalled();

  // Even if the same QR is presented, decisions made about another sheet must be discarded.
  await act(async () => result.current.addSeal(text));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByText("0/11 reviewed")).toBeTruthy();
  expect(reading().getByText("Can't tell").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("Finish & clear"));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.queryByText("Tim Doe")).toBeNull();
  expect(result.current.credential).toBeNull();
});

it("keeps an existing QRed collection intact when a W3C code is scanned", async () => {
  const { seals } = await createQRedSeals({ content: "Fictional QRed page", ...paddedDemoKeys });
  const { result } = renderHook(useSealVerification);
  await act(async () => result.current.addSeal(seals[0]));
  await act(async () => result.current.addSeal(text));
  expect(result.current.seals).toEqual(seals);
  expect(result.current.credential).toBeNull();
  expect(result.current.notice).toContain("Finish and clear");
});

it("does not disclose invalid credential fields, raw QR data or internal errors", async () => {
  const { result } = renderHook(useSealVerification);
  vi.spyOn(verifier, "verifyBirthCredential")
    .mockResolvedValueOnce({ proofValid: false, fields: [{ id: "name", value: "Tim Doe" }] })
    .mockRejectedValueOnce(new Error(text));
  await act(async () => result.current.addSeal(text));
  const view = render(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("Signature check failed");
  expect(document.body.textContent).not.toContain("Tim Doe");
  expect(screen.queryByText("Check printed birth date")).toBeNull();
  await act(async () => result.current.addSeal(text));
  view.rerender(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("unsupported credential format");
  expect(document.body.textContent).not.toContain(text);
});

it.each([["expired", "has expired"], ["notYetValid", "in the future"]])(
  "warns about %s even with a matching signature", async (property, message) => {
    const { result } = renderHook(useSealVerification);
    vi.spyOn(verifier, "verifyBirthCredential").mockResolvedValueOnce({ proofValid: true, [property]: true, fields: [] });
    await act(async () => result.current.addSeal(text));
    render(<SealVerification verification={result.current} />);
    expect(screen.getByRole("alert").textContent).toContain(message);
  });

it.each(["pagehide", "photo", "new scan"])("ignores a signature result completed after %s", async action => {
  const { result } = renderHook(useSealVerification);
  const delayed = Promise.withResolvers();
  const verify = vi.spyOn(verifier, "verifyBirthCredential").mockReturnValueOnce(delayed.promise);
  let pending;
  act(() => { pending = result.current.addSeal(text); });
  await waitFor(() => expect(verify).toHaveBeenCalledOnce());
  if (action === "pagehide") act(() => window.dispatchEvent(new Event("pagehide")));
  if (action === "photo") act(() => result.current.beginPhotoCheck());
  if (action === "new scan") await act(async () => result.current.addSeal("VC1-R?"));
  await act(async () => {
    delayed.resolve({ proofValid: true, fields: [{ id: "name", value: "Tim Doe" }] });
    await pending;
  });
  if (action === "new scan") expect(result.current.credential.state).toBe("unsupported");
  else expect(result.current.credential).toBeNull();
});

it("withholds fields and issuer trust when the local list lacks the requested web key", async () => {
  const { result } = renderHook(useSealVerification);
  vi.spyOn(verifier, "verifyBirthCredential").mockResolvedValueOnce({
    proofValid: null, keyId: "did:web:records.example#one", issuer: "did:web:records.example",
  });
  await act(async () => result.current.addSeal(text));
  render(<SealVerification verification={result.current} />);
  expect(screen.getByRole("alert").textContent).toContain("Signature unchecked");
  expect(screen.queryByText("Issuer recognized")).toBeNull();
  expect(screen.queryByText("Signed fields")).toBeNull();
});

async function signedLicense(issuer) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = { type: "JsonWebKey2020", id: issuer + "#one", controller: issuer, publicKeyJwk: publicKey.export({ format: "jwk" }) };
  const vc = "https://www.w3.org/ns/credentials/v2", context = "https://w3id.org/vc-barcodes/v1";
  const documentLoader = async url => ({ contextUrl: null, documentUrl: url, document: url === vc ? contexts.get(vc) : barcodeContext });
  const typeTableLoader = async () => new Map([
    ["context", new Map([[vc, 32768], [context, 32769]])],
    ["https://w3id.org/security#cryptosuiteString", new Map([["ecdsa-xi-2023", 4]])],
  ]);
  const document = { "@context": [vc, context], type: ["VerifiableCredential", "OpticalBarcodeCredential"], issuer,
    credentialSubject: { type: "AamvaDriversLicenseScannableInformation", protectedComponentIndex: "ugAAA" } };
  const proof = { type: "DataIntegrityProof", cryptosuite: "ecdsa-xi-2023", proofPurpose: "assertionMethod", verificationMethod: key.id };
  const suite = createCryptosuite({ extraInformation: createHash("sha256").update("DACAVERY\n").digest() });
  const message = await suite.createVerifyData({ cryptosuite: suite, document, proof, documentLoader });
  proof.proofValue = "z" + base58(new Uint8Array(sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" })));
  const bytes = await encode({ jsonldDocument: { ...document, proof }, documentLoader, typeTableLoader, registryEntryId: 100 });
  const dl = "DLDACAVERY\nDCSEXAMPLE\r", zz = "ZZZZA" + Buffer.from(bytes).toString("base64url") + "\r";
  const size = value => String(value).padStart(4, "0");
  const barcode = "@\n\x1e\rANSI 999999100002DL0041" + size(dl.length) + "ZZ" + size(41 + dl.length) + size(zz.length) + dl + zz;
  return { barcode, keys: { id: issuer, assertionMethod: [key] } };
}

function Check({ barcode }) {
  const { credential, checkCredential, clearCredential } = useBirthCredential();
  return <>
    <button onClick={() => checkCredential(barcode)}>Check barcode</button>
    {credential && <BirthCredential active key={credential.id} credential={credential} onFinish={clearCredential} />}
  </>;
}

it("reports a license read without a supported credential and keeps its fields private", async () => {
  const dl = "DLDACAVERY\nDCSEXAMPLE\r";
  const barcode = "@\n\x1e\rANSI 999999100001DL0031" + String(dl.length).padStart(4, "0") + dl;
  render(<Check barcode={barcode} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect(await screen.findByRole("heading", { name: "License barcode read" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("No supported digital signature");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Compare with front of card" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/AVERY|EXAMPLE|Signature matches|Compare with paper/);
  expect(fetch).not.toHaveBeenCalled();
});

it("offers no comparison for an ID containing only internal, unknown or empty fields", async () => {
  const id = "IDDCKINVENTORY\nDDEU\nZZXPRIVATE\nDAC   \r";
  const barcode = "@\n\x1e\rANSI 999999100001ID0031" + String(id.length).padStart(4, "0") + id;
  render(<Check barcode={barcode} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect(await screen.findByText(/No supported fields/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/INVENTORY|PRIVATE|Compare with front of card/);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps a damaged credential out of the unsigned comparison even when its directory lengths are valid", async () => {
  const { barcode } = await signedLicense("did:web:office.example");
  // The published fixture also fails its special length check if ZZA changes.
  // A correctly sized ZZ isolates the missing credential field.
  render(<Check barcode={barcode.replace("ZZZZA", "ZZZZB")} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect(await screen.findByText(/damaged or uses an unsupported credential/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/AVERY|EXAMPLE|Compare with front of card/);
  expect(fetch).not.toHaveBeenCalled();
});

const cheqdId = "did:cheqd:mainnet:194f52e8-5e1b-49f0-b396-3b0bddbd5304";

it.each([
  ["did:web:records.example:licensing", "https://records.example/licensing/did.json"],
  [cheqdId, "https://resolver.cheqd.net/1.0/identifiers/" + cheqdId],
])("only reveals the license fields after opt-in and local verification against %s", async (issuer, url) => {
  const { barcode, keys } = await signedLicense(issuer);
  const response = issuer === cheqdId ? { didDocument: keys } : keys;
  fetch.mockImplementation(async () => Response.json(response));
  const view = render(<Check barcode={barcode} />);
  const start = () => fireEvent.click(screen.getByText("Check barcode"));
  start();
  await screen.findByText(/Signature unchecked/);
  expect(document.body.textContent).not.toContain("AVERY");
  expect(screen.queryByText("Compare with front of card")).toBeNull();
  expect(document.body.textContent).toContain(new URL(url).hostname);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Look up key" }));
  expect(await screen.findByText("AVERY")).toBeTruthy();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ credentials: "omit" }));
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText(/Signature matches a key published/).textContent).toContain(new URL(url).hostname);
  expect(screen.getByText("Outside signature coverage (1)")).toBeTruthy();
  expect(screen.queryByText("Look up key")).toBeNull();
  view.rerender(<Check barcode={barcode.replace("AVERY", "AVERI")} />);
  start();
  await screen.findByText(/Signature unchecked/);
  fireEvent.click(screen.getByRole("button", { name: "Look up key" }));
  expect(await screen.findByText(/Signature check failed/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/AVERI|AVERY|Compare with front of card/);
  expect(screen.queryByText("Look up key")).toBeNull();
});

it("keeps the locally verified birth fields and decisions when a matching key is found online", async () => {
  render(<Check barcode={text} />);
  fireEvent.click(screen.getByText("Check barcode"));
  await screen.findByText("Signature matches the key in this barcode.");
  fireEvent.click(screen.getByText("Difference found"));
  const issuer = "did:web:hospital.example:issuer";
  const { publicKeyMultibase } = await verifier.verifyBirthCredential(text);
  fetch.mockResolvedValueOnce(Response.json({ id: issuer, assertionMethod: [
    { type: "Multikey", id: "#key", controller: issuer, publicKeyMultibase },
  ] }));
  const summary = screen.getByText("Signing key · Check online");
  expect(summary.closest("details").open).toBe(false);
  fireEvent.click(summary);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Look up key" }));
  await screen.findByText(/Signature matches a key published/);
  expect(screen.getByText(issuer + "#key")).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("1/11 reviewed")).toBeTruthy();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://hospital.example/issuer/did.json", expect.anything());
});

it("keeps a missing key unchecked offline and cancels its lookup when a new scan starts", async () => {
  const { barcode, keys } = await signedLicense("did:web:office.example");
  const pending = Promise.withResolvers();
  fetch.mockReturnValueOnce(pending.promise);
  const view = render(<Check barcode={barcode} />);
  const start = () => fireEvent.click(screen.getByText("Check barcode"));
  start();
  fireEvent.click(await screen.findByRole("button", { name: "Continue offline" }));
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByText(/Signature unchecked/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("AVERY");
  fireEvent.click(screen.getByText("Show online lookup"));
  fireEvent.click(screen.getByText("Look up key"));
  const { signal } = fetch.mock.calls[0][1];
  view.rerender(<Check barcode={text} />);
  start();
  await screen.findByText("Signature matches the key in this barcode.");
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(Response.json(keys)));
  expect(document.body.textContent).not.toContain("AVERY");
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
});

it("rechecks the saved cheqd grant, P-256 issuer key and signed license locally before showing any attribution", async () => {
  const { barcode, keys } = await signedLicense(cheqdId);
  const iss = "did:cheqd:mainnet:55dbc8bf-fba3-4117-855c-1e0dc1d3bb47";
  const address = iss + "/resources/71cc8d61-d769-44ca-a492-4128648b5058";
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const authentication = [{ id: iss + "#one", type: "JsonWebKey2020", controller: iss,
    publicKeyJwk: publicKey.export({ format: "jwk" }) }];
  const vc = { type: ["VerifiableCredential", "VerifiableAccreditationToAttest"], credentialSubject: {
    name: "Example Clerk", accreditedFor: [{ schemaId: "https://example.org/birth", types: ["BirthCertificate"] }],
  } };
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = part({ alg: "EdDSA" }) + "." + part({ iss, vc, sub: cheqdId, nbf: 1700000000 });
  const jwt = input + "." + sign(null, Buffer.from(input), privateKey).toString("base64url");
  fetch.mockResolvedValueOnce(Response.json({ didDocument: { id: iss, authentication } }))
    .mockResolvedValueOnce(new Response(jwt)).mockResolvedValueOnce(Response.json({ didDocument: keys }));
  const grant = await readAccreditation(address);
  const assertions = await lookupKeys(planLookup(cheqdId));
  const storage = "qred.cheqd.accreditations.v1";
  try {
    await saveAccreditation(null, grant, "Example Registrar", assertions, new AbortController().signal);
    fetch.mockClear();
    const view = render(<Check barcode={barcode} />);
    const check = async () => {
      fireEvent.click(screen.getByText("Check barcode"));
      fireEvent.click(await screen.findByText("Use saved cheqd key offline"));
    };
    await check();
    await screen.findByText("AVERY");
    await screen.findByText("Example Clerk");
    expect(screen.getByText("Example Registrar")).toBeTruthy();
    expect(screen.getByText(/This credential type is not listed/)).toBeTruthy();
    expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
    expect(screen.getByText(/matches a saved cheqd key/)).toBeTruthy();
    view.rerender(<Check barcode={barcode.replace("AVERY", "AVERI")} />);
    await check();
    await screen.findByText(/Signature check failed/);
    expect(document.body.textContent).not.toMatch(/AVERI|AVERY|Example Clerk|Example Registrar/);
    view.unmount();
    const scope = { source: { id: cheqdId + "#one", provider: "cheqd" }, credentialType: "BirthCertificate", now: Date.now() };
    const evidence = render(<CheqdEvidence {...scope} created={grant.from} />);
    await screen.findByText(/credential type and claimed signing date match/);
    expect(screen.getByText(/Current authority and revocation status are unconfirmed/)).toBeTruthy();
    evidence.rerender(<CheqdEvidence {...scope} created={grant.from - 1} />);
    expect(screen.getByText(/signing date falls outside/)).toBeTruthy();
    evidence.rerender(<CheqdEvidence {...scope} created={scope.now + 1000} />);
    expect(screen.getByText(/signing date is in the future/)).toBeTruthy();
    evidence.rerender(<CheqdEvidence {...scope} source={{ id: iss + "#one", provider: "cheqd" }} />);
    expect(screen.queryByText("Example Clerk")).toBeNull();
    evidence.unmount();
    const raw = localStorage.getItem(storage);
    expect(raw).not.toMatch(/AVERY|AVERI/);
    const other = await signedLicense(cheqdId);
    fetch.mockResolvedValueOnce(Response.json({ didDocument: other.keys }));
    const [replacement] = await lookupKeys(planLookup(cheqdId));
    fetch.mockClear();
    localStorage.setItem(storage, raw.replace(assertions[0].publicKey, replacement.publicKey));
    const corrupt = renderHook(useAccreditations);
    await waitFor(() => expect(corrupt.result.current.damaged).toBe(true));
    expect(corrupt.result.current.grants).toEqual([]);
    corrupt.unmount();
    localStorage.setItem(storage, raw.replace(jwt, jwt.slice(0, -2) + (jwt.endsWith("AA") ? "AQ" : "AA")));
    const { result } = renderHook(useAccreditations);
    await waitFor(() => expect(result.current.damaged).toBe(true));
    expect(result.current.grants).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem(storage);
  }
});

it("never offers front comparison when a California card lacks a required signature", async () => {
  const dl = "DLDAJCA\nDACSAMPLE\nDBD09292025\r";
  const barcode = "@\n\x1e\rANSI 636014100101DL0031" + String(dl.length).padStart(4, "0") + dl;
  render(<Check barcode={barcode} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect((await screen.findByRole("alert")).textContent).toContain("California DMV signature missing");
  expect(document.body.textContent).not.toMatch(/SAMPLE|Compare with front of card/);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps a recovered state signature distinct from DMV confirmation and stops review on a mismatch", async () => {
  const profile = printedKeys.recoveredKeys["636001"];
  const { text: card, point } = legacyCard("636001", profile);
  const view = render(<Check barcode={card} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect(await screen.findByText(/does not match the saved barcode key/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/F987654321|Compare with paper/);
  vi.spyOn(printedKeys, "recoveredKeys", "get").mockReturnValue({ "636001": { ...profile, point } });
  view.rerender(<Check barcode={card} />);
  fireEvent.click(screen.getByText("Check barcode"));
  expect(await screen.findByText(/independently recovered New York/)).toBeTruthy();
  expect(screen.getByText("Issuer authority unconfirmed")).toBeTruthy();
  expect(screen.getByText("F987654321")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Compare with paper" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/Issuer recognized|License status valid/);
  expect(fetch).not.toHaveBeenCalled();
});

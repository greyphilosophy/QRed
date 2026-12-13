/* @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lookupTarget, matchingKey } from "../external/nativeKey.js";
import { createQRedSeals } from "../qredSealer.js";
import { verifyQRedSeals } from "../qredVerifier.js";
import { unpaddedDemoKeys } from "../testSupport/fixtureFiles.js";
import { IssuerStatus } from "../vc/IssuerStatus.jsx";
import { SignerInformation, useSignerReview } from "../verifier/SignerInformation.jsx";
import domains from "./dotgov/domains.json";
import release from "./dotgov/release.json";
import ror from "./ror/release.json";
import * as sync from "./sync.js";

vi.mock("./fdic/domains.json?raw", () => ({
  default: JSON.stringify({ "www.bank.example": ["Fictional Savings Bank", "1234"] }),
}));

function Signer({ page }) {
  const info = useSignerReview([page]);
  return <SignerInformation info={info} />;
}

const host = "dshs.wa.gov";
const issuer = "did:web:" + host + ":office";
const method = issuer + "#one";
const source = { provider: "did:web", id: method, host };
const checked = { status: "VALID", signature_valid: true, metadata_authenticated: true };
const registration = () => screen.queryByText(/CISA .gov directory/)?.closest("p");
const organization = () => screen.queryByText(/Research Organization Registry/)?.closest("p");

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shows the exact organization and parent registration offline only after verifying a QRed seal with the published did:web key", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const { seals } = await createQRedSeals({ ...unpaddedDemoKeys, issuerDid: method, content: "Fictional test" });
  const pending = await verifyQRedSeals(seals, "");
  const view = render(<Signer page={pending} />);
  expect(registration()).toBeFalsy();
  expect(organization()).toBeFalsy();
  view.rerender(<Signer page={await verifyQRedSeals(seals, unpaddedDemoKeys.publicKey)} />);
  expect(registration()).toBeFalsy();
  expect(organization()).toBeFalsy();
  const target = lookupTarget([pending]);
  const keys = [{ algorithm: "Ed25519", id: method, publicKey: unpaddedDemoKeys.publicKey }];
  const externalKey = await matchingKey(target, keys, target.plan);
  const verified = await verifyQRedSeals(seals, "", undefined, { externalKey });
  expect(verified.externalSource).toEqual(source);
  view.rerender(<Signer page={verified} />);
  expect(registration().textContent).toContain("Parent domain wa.gov");
  expect(registration().textContent).toContain(domains["wa.gov"]);
  expect(registration().querySelector(`time[datetime="${release.publishedAt}"]`)).toBeTruthy();
  expect(organization().textContent).toContain("Organization for dshs.wa.gov");
  expect(organization().textContent).toContain("Washington Department of Social and Health Services");
  expect(organization().textContent).toContain("01g7ypx22");
  expect(organization().textContent).not.toContain("02v5yps25");
  expect(organization().querySelector(`time[datetime="${ror.publishedAt}"]`)).toBeTruthy();
  expect(organization().querySelector("a")).toBeNull();
  expect(screen.getByText("Signer identity unconfirmed.")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("ignores unverified signatures, unmatched hosts and non-web sources", () => {
  const view = render(<Signer page={{ ...checked, externalSource: source }} />);
  expect(registration()).toBeTruthy();
  expect(organization()).toBeTruthy();
  for (const patch of [{ status: "UNVERIFIED" }, { signature_valid: false }, { externalSource: null },
    { externalSource: { ...source, id: "did:web:example.org#one" } },
    { externalSource: { ...source, provider: "cheqd" } },
    { externalSource: { ...source, host: "wa.gov" } }]) {
    view.rerender(<Signer page={{ ...checked, externalSource: source, ...patch }} />);
    expect(registration()).toBeFalsy();
    expect(organization()).toBeFalsy();
  }
});

it("gives context only for a verified account email and never treats a domain as evidence of signer authority", () => {
  const identity = { name: "Fictional User", name_source: "google", provider: "google", email: "example@WA.GOV" };
  const page = { ...checked, identity_authenticated: true, identity, version: "4",
    account_issuer: { id: "https://qred.org", organization: "QRed", domain: "qred.org" } };
  const view = render(<Signer page={page} />);
  expect(registration().textContent).toContain("Registered domain wa.gov");
  expect(organization().textContent).toContain("02v5yps25");
  expect(registration().textContent).toContain("does not verify the signer or their authority");
  expect(screen.getByText("Do you recognize this email address?")).toBeTruthy();
  for (const patch of [{ identity_authenticated: false }, { account_issuer: null }, { metadata_authenticated: false },
    ...["microsoft", "amazon", "meta"].map(provider => ({ identity: { ...identity, provider, name_source: provider } })),
    { identity: { ...identity, name_source: "self" } },
    ...["wa.gov.example", "badwa.gov", "wa.gov.", "user@wa.gov", "xn--fake.wa.gov", "K.wa.gov", "wa。gov",
      "bad..wa.gov", "-bad.wa.gov", " /wa.gov", "https://wa.gov"].map(domain =>
      ({ identity: { ...identity, email: "example@" + domain } }))]) {
    view.rerender(<Signer page={{ ...page, ...patch }} />);
    expect(registration()).toBeFalsy();
    expect(organization()).toBeFalsy();
  }
});

it("matches verified non-government mailboxes by exact domain with no suffix or subdomain guessing", () => {
  const page = { ...checked, identity_authenticated: true, version: "4", account_issuer: { id: "https://qred.org" } };
  const account = domain => <Signer page={{ ...page, identity: {
    name: "Fictional User", name_source: "google", provider: "google", email: "example@" + domain,
  } }} />;
  const view = render(account("WASHINGTON.EDU"));
  expect(organization().textContent).toContain("University of Washington");
  expect(organization().textContent).toContain("00cvxb145");
  expect(organization().textContent).toContain("Confirm employment separately");
  expect(registration()).toBeFalsy();
  for (const domain of ["fictional.washington.edu", "washington.edu.example", "badwashington.edu", "fictional.dshs.wa.gov"]) {
    view.rerender(account(domain));
    expect(organization()).toBeFalsy();
  }
  expect(registration().textContent).toContain("Parent domain wa.gov");
});

it("requires a checked W3C proof and key source and leaves the authorization result unchanged", () => {
  const result = { issuer, proofValid: true, source, keyId: method };
  const view = render(<IssuerStatus result={result} />);
  expect(registration().textContent).toContain(domains["wa.gov"]);
  expect(organization().textContent).toContain("01g7ypx22");
  expect(screen.getByRole("status").textContent).toBe("Issuer authority unconfirmed");
  for (const patch of [{ proofValid: null }, { proofValid: false }, { source: null }]) {
    view.rerender(<IssuerStatus result={{ ...result, ...patch }} />);
    expect(registration()).toBeFalsy();
    expect(organization()).toBeFalsy();
  }
});

it("shows a listed method's domain only while its exact signed-list match still applies", () => {
  const now = Date.now(), valid = { state: "active", effectiveAt: new Date(now - 60000).toISOString(),
    expiresAt: new Date(now + 60000).toISOString() };
  const key = { ...valid, id: method, publicKeyMultibase: "fixture" };
  const record = { ...valid, id: issuer, keys: [key], organization: "Fictional office",
    credentialTypes: ["BirthCertificateCredential"] };
  const snapshot = { schema: 3, issuedAt: valid.effectiveAt, issuers: [record] };
  const registry = vi.spyOn(sync, "getRegistrySnapshot").mockReturnValue(snapshot);
  const result = { issuer, keyId: method, proofValid: true, publicKeyMultibase: key.publicKeyMultibase,
    credentialType: record.credentialTypes[0], created: now - 1000, from: now - 2000, until: now + 60000 };
  const view = render(<IssuerStatus result={result} />);
  expect(registration().textContent).toContain(domains["wa.gov"]);
  expect(organization().textContent).toContain("01g7ypx22");
  expect(screen.getByRole("status").textContent).toBe("Issuer recognized in saved list");
  registry.mockReturnValue({ ...snapshot, issuers: [{ ...record, state: "revoked" }] });
  view.rerender(<IssuerStatus result={result} />);
  expect(registration()).toBeFalsy();
  expect(organization()).toBeFalsy();
  expect(screen.getByText(/authorization has been revoked/)).toBeTruthy();
});

it("describes a bank-reported website only for an exact verified host, without authenticating the signer or an account", () => {
  vi.stubGlobal("fetch", vi.fn());
  const bank = () => screen.queryByText(/FDIC BankFind/)?.closest("p");
  const web = (host, patch) => <Signer page={{ ...checked, externalSource: {
    provider: "did:web", host, id: "did:web:" + host + "#issuer",
  }, ...patch }} />;
  const host = "www.bank.example";
  const view = render(web(host));
  expect(bank().textContent).toContain("Fictional Savings Bank");
  expect(bank().textContent).toContain(host);
  expect(bank().textContent).toContain("FDIC certificate number 1234");
  expect(bank().textContent).toContain("does not verify a bank account");
  expect(bank().querySelector("time[datetime]")).toBeTruthy();
  expect(bank().querySelector("a")).toBeNull();
  expect(screen.getByText("Signer identity unconfirmed.")).toBeTruthy();
  for (const patch of [{ status: "UNVERIFIED" }, { signature_valid: false }, { externalSource: null }]) {
    view.rerender(web(host, patch));
    expect(bank()).toBeFalsy();
  }
  for (const other of ["bank.example", "office." + host, host + ".invalid", "x" + host]) {
    view.rerender(web(other));
    expect(bank()).toBeFalsy();
  }

  const account = { ...checked, identity_authenticated: true, version: "4", account_issuer: { id: "https://qred.org" },
    identity: { name: "Sample", name_source: "google", provider: "google", email: "test@WWW.BANK.EXAMPLE" } };
  view.rerender(<Signer page={account} />);
  expect(bank().textContent).toContain("Fictional Savings Bank");
  view.rerender(<Signer page={{ ...account, identity_authenticated: false }} />);
  expect(bank()).toBeFalsy();
  expect(fetch).not.toHaveBeenCalled();
});

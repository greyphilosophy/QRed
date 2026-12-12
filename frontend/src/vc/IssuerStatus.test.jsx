/* @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IssuerStatus } from "./IssuerStatus.jsx";

let snapshot, update;
vi.mock("../registry/sync.js", () => ({
  getRegistrySnapshot: () => snapshot,
  getLastRegistryCheck: () => null,
  subscribeRegistry: listener => { update = listener; return () => { update = null; }; },
}));
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("withdraws live authorization on suspension, expiry or a stale list even with the original result still open", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const date = ms => new Date(now + ms).toISOString();
  const validity = { state: "active", effectiveAt: date(-5000), expiresAt: date(60000) };
  const key = { id: "did:web:fictional.gov#one", publicKeyMultibase: "test", ...validity };
  const issuer = { id: "did:web:fictional.gov", organization: "Example Office", credentialTypes: ["BirthCertificateCredential"],
    keys: [key], ...validity };
  const current = { issuers: [issuer], issuedAt: date(-1000), refreshAfter: date(1000), expiresAt: date(2000) };
  snapshot = current;
  const result = { proofValid: true, issuer: issuer.id, keyId: key.id, credentialType: issuer.credentialTypes[0],
    publicKeyMultibase: key.publicKeyMultibase, created: now, from: now, until: now + 3000 };
  render(<IssuerStatus result={result} />);
  const change = state => act(() => {
    snapshot = { ...current, issuers: [{ ...issuer, state }] };
    update();
  });
  expect(screen.getByText("Issuer recognized")).toBeTruthy();
  change("suspended");
  expect(screen.getByText(/authorization is suspended/)).toBeTruthy();
  expect(screen.queryByText("Issuer recognized")).toBeNull();
  change("revoked");
  expect(screen.getByText(/authorization has been revoked/)).toBeTruthy();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  change("active");
  expect(screen.getByText("Issuer recognized")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByText("Issuer recognized")).toBeNull();
  expect(screen.getByText("Issuer recognized in saved list")).toBeTruthy();
  expect(screen.queryByText("Authorized to issue birth certificates.")).toBeNull();
  expect(screen.getByText(/Later changes may be missing/)).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText(/issuer list has expired/)).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText(/credential has expired/)).toBeTruthy();
});

it("asks for a new scan when the missing web key arrives instead of treating an unchecked proof as rejected", () => {
  snapshot = null;
  const issuer = "did:web:fictional.gov", keyId = issuer + "#one";
  render(<IssuerStatus result={{ proofValid: null, issuer, keyId }} />);
  expect(screen.getByText(/Signature unchecked/)).toBeTruthy();
  const date = ms => new Date(Date.now() + ms).toISOString();
  act(() => {
    snapshot = { issuedAt: date(-1000), refreshAfter: date(60000), expiresAt: date(120000),
      issuers: [{ id: issuer, organization: "Example Office", state: "active", keys: [
        { id: keyId, publicKeyMultibase: "test", state: "active" },
      ] }] };
    update();
  });
  expect(screen.queryByText(/key is not authorized/)).toBeNull();
  expect(screen.queryByText("Issuer recognized")).toBeNull();
  expect(screen.getByText(/Scan again to check the signature/)).toBeTruthy();
});

it("keeps an exact saved match informational and shows specific problems even without a live check", () => {
  const now = Date.now(), date = offset => new Date(now + offset).toISOString();
  const validity = { effectiveAt: date(-100000), expiresAt: date(100000) };
  const key = { id: "did:web:office.example#one", publicKeyMultibase: "material", ...validity };
  const issuer = { id: "did:web:office.example", organization: "Example Office", credentialTypes: ["BirthCertificateCredential"],
    keys: [key], state: "active", ...validity };
  snapshot = { schema: 3, issuedAt: date(-50000), issuers: [issuer] };
  const result = { issuer: issuer.id, proofValid: true, keyId: key.id, publicKeyMultibase: key.publicKeyMultibase,
    credentialType: issuer.credentialTypes[0], created: now - 1000, from: now - 5000, until: now + 100000 };
  const view = render(<IssuerStatus result={result} />);
  const heading = screen.getByRole("status");
  expect(heading.textContent).toBe("Issuer recognized in saved list");
  expect(heading.parentElement.dataset.recognized).toBe("true");
  expect(heading.parentElement.dataset.current).toBe("false");
  expect(screen.getByText(/on the claimed signing date/)).toBeTruthy();
  expect(screen.queryByText(/unconfirmed|stale|connection|unknown/i)).toBeNull();
  expect(screen.getByText("Revocation status unavailable")).toBeTruthy();
  for (const [record, change, message] of [
    [{ state: "suspended" }, {}, /authorization is suspended/],
    [{ state: "revoked" }, {}, /authorization has been revoked/],
    [{ keys: [{ ...key, expiresAt: key.effectiveAt }] }, {}, /excludes this key/],
    [{}, { publicKeyMultibase: "other" }, /key is not authorized/],
    [{}, { credentialType: "AamvaDriversLicenseScannableInformation" }, /not authorized to issue driver/],
    [{}, { proofValid: null }, /Signature unchecked/],
    [{}, { created: undefined }, /no signing date/],
    [{}, { created: now - 150000 }, /outside its authorization dates/],
  ]) {
    snapshot = { ...snapshot, issuers: [{ ...issuer, ...record }] };
    view.rerender(<IssuerStatus result={{ ...result, ...change }} />);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByRole("status").parentElement.dataset.recognized).toBe("false");
  }
});

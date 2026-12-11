import { vi } from "vitest";

vi.mock("../trustedAuthorities.json", () => ({ default: { da522162396ab2d0: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" } }));

vi.mock("../registry/account-issuers.json", () => {
  const dates = { state: "active", effectiveAt: "2026-10-01T00:00:00Z", expiresAt: null };
  return { default: { profile: "QRedAccountAttestation", version: 1, issuers: [{
    ...dates, organization: "Example Accounts", domain: "accounts.example", id: "https://accounts.example",
    credentialTypes: ["QRedAccountAttestation"], keys: [{ ...dates, id: "da522162396ab2d0", algorithm: "Ed25519",
      publicKeyBase64Url: "eC4VZfi1rwwnKF-m5H0wg5kJ9OGeNhPddtr2yQI5i0Q" }],
  }] } };
});

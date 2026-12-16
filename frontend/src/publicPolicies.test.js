import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readProjectFile = relativePath => readFileSync(new URL(relativePath, import.meta.url), "utf8");
const pages = ["privacy", "data-deletion", "terms", "security"];
const nav = pages.map(slug => "/" + slug + ".html");

describe("public QRed policy and security pages", () => {
  it.each(pages)("%s is a complete, standalone, navigable HTML page", slug => {
    const html = readProjectFile("../public/" + slug + ".html");
    expect(html).toMatch(/<!doctype html>/i);
    expect(html).toMatch(/<title>[^<]+\| QRed<\/title>/);
    expect(html).toContain('<main id="main"');
    expect(html).toContain('href="/legal.css"');
    expect(html).toContain('href="mailto:greyphilosophy%2BQRed@gmail.com"');
    expect(html).toMatch(/Last updated: [A-Z][a-z]+ \d{1,2}, \d{4}/);
    for (const link of nav) expect(html).toContain('href="' + link + '"');
    expect(html).toContain('aria-current="page"');
    // Sensitive readers should never load third-party JavaScript or tracking
    // merely by opening legal/security documentation.
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<iframe\b/i);
    expect(html).not.toContain("TODO");
  });

  it("describes locally held documents and potentially public seal evidence", () => {
    const html = readProjectFile("../public/privacy.html");
    expect(html).toContain("on the user's device");
    expect(html).toContain("SHA-256 page commitments");
    expect(html).toContain("SHA-256 fingerprint of the finished file");
    expect(html).toContain("its byte length, and original and final page counts");
    expect(html).toContain("could recognize repeated fingerprints or test guesses about known pages or files");
    expect(html).toContain("anybody who receives a copy");
    expect(html).toContain("hosting infrastructure");
  });

  it.each(["privacy", "security"])("%s explains how to avoid sending page fingerprints during sign-in preparation", slug => {
    const text = readProjectFile("../public/" + slug + ".html").replace(/<[^>]+>/g, "");
    expect(text).toMatch(/Private key \(offline\) before choosing a PDF/i);
    expect(text).toMatch(/page commitments[^.]*QRed Worker[^.]*before you choose a provider/i);
  });

  it.each(["privacy", "security"])("%s describes the limited wallet request and local response processing", slug => {
    const html = readProjectFile("../public/" + slug + ".html");
    expect(html).toContain("Check age 18+ with wallet");
    expect(html).toContain("Connect to wallet");
    expect(html).toMatch(/all supported document fields[^.]*address, birth date, portrait/i);
    expect(html).toContain("no retention");
    expect(html).toContain("remember Bluetooth permissions");
    expect(html).toContain("does not upload the QR");
    expect(html).toContain("age_over_18");
    expect(html).toMatch(/decrypts the response (?:in your browser|locally)/i);
  });

  it.each(["privacy", "security"])("%s explains opt-in public key and accreditation requests", slug => {
    const html = readProjectFile("../public/" + slug + ".html");
    expect(html).toContain("did:web");
    expect(html).toContain("resolver.cheqd.net");
    expect(html).toContain("cheqd accreditations");
    expect(html).toContain("Forget source");
    expect(html).not.toMatch(/at startup and hourly|registry\/issuers\.jws/i);
    expect(html).toContain("/.well-known/jwks.json");
    expect(html).toContain("api.github.com");
    expect(html).toContain("gitlab.com");
    expect(html).toMatch(/only (?:if|after) you (?:choose|approve)/i);
    expect(html).toContain("IP address");
    expect(html).not.toContain("Scans never send an issuer name");
  });

  it("makes account data deletion instructions public and actionable", () => {
    const html = readProjectFile("../public/data-deletion.html");
    expect(html).toContain("QRed data deletion request");
    expect(html).toContain("identity provider");
    expect(html).toContain("cannot remotely erase or revoke every copy");
  });

  it("includes the listed SMART Health Card issuer among optional key sources", () => {
    const html = readProjectFile("../public/terms.html");
    expect(html).toMatch(/public key lookups[^.]*SMART Health Card issuer/i);
  });

  it("avoids implying CJIS authorization or a legal guarantee", () => {
    const html = readProjectFile("../public/terms.html");
    expect(html).toContain("not</strong> claim");
    expect(html).toContain("CJIS");
    expect(html).toContain("as is");
  });

  it("provides an accessible self-hosted diagram with equivalent textual flow details", () => {
    const html = readProjectFile("../public/security.html");
    const svg = readProjectFile("../public/qred-network-data-flow.svg");
    expect(html).toContain('src="/qred-network-data-flow.svg"');
    expect(html).toContain("Trust boundaries");
    expect(html).toContain("Microsoft");
    expect(svg).toContain("<title");
    expect(svg).toContain("<desc");
    expect(svg).toContain("Keeps PDFs and page text local");
    expect(svg).not.toMatch(/<script\b/i);
    expect(svg).not.toMatch(/<foreignObject\b/i);
  });

  it("publishes registry provenance and limits independently of the application", () => {
    const html = readProjectFile("../public/security.html");
    for (const file of ["fdic/domains.json", "fdic/release.json", "ror/domains.json", "ror/release.json", "crl/lists.json", "crl/release.json",
      "state-mdl/authorities.json", "dotgov/domains.json", "vci/vci_snapshot.json",
      "vci/vci_snapshot.crt", "vci/vci_snapshot.sig", "vci/release.json", "dotgov/release.json"]) {
      expect(html).toContain('href="/registry/' + file + '"');
    }
    expect(html).toContain("CC BY 4.0");
    expect(html).toContain("CC0");
  });

  it.each(["privacy", "data-deletion"])("%s explains persistent local keys and removal", slug => {
    const html = readProjectFile("../public/" + slug + ".html");
    expect(html).toContain("Remembered signing keys");
    expect(html).toContain("cheqd accreditations");
    expect(html).toContain("Forget source");
    expect(html).toContain("Forget");
    expect(html).toContain("Finish &amp; clear");
  });

  it("links the four pages from About QRed and the standalone verifier", () => {
    const files = ["./AboutQRed.jsx", "../verifier.html"];
    for (const name of files) {
      const html = readProjectFile(name);
      for (const link of nav) expect(html).toContain('href="' + link + '"');
    }
  });
});

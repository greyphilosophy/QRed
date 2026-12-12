import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

describe("QRed public assets and routing", () => {
  it("keeps local developer services on loopback and disables optional test servers", () => {
    const config = read("../vite.config.js");
    expect(config).toContain('host: "localhost"');
    expect(config).toContain('preview: { host: "localhost" }');
    expect(config).toContain("api: false");
    expect(config).toContain("browser: { enabled: false }");
    expect(config).toContain("cors: false");
    expect(config).toContain("strict: true");
    for (const pattern of [".env", ".env.*", "*.{crt,pem}", "**/.git/**",
      "**/.dev.vars", "**/.dev.vars.*", "**/*.private-key.txt",
      "**/qred-ed25519-private-key*.txt", "**/qred-ml-dsa-44-private-key*.txt", "**/qred-ml-dsa-65-private-key*.txt", "**/test-artifacts/**"]) {
      expect(config).toContain(JSON.stringify(pattern));
    }
  });

  it("keeps root Workers and Pages builds separate", () => {
    const root = JSON.parse(read("../../package.json")).scripts;
    const frontend = JSON.parse(read("../package.json")).scripts;
    expect(root.build).toBe("cd frontend && npm ci && npm run build:pages");
    expect(root["build:worker"]).toBe("cd frontend && npm ci && npm run build:worker");
    expect(frontend["build:worker"]).toBe("npm run build");
    expect(frontend["build:pages"]).toContain("node scripts/buildPagesWorker.mjs");
  });

  it("serves a genuine 404 instead of the app shell for unknown paths", () => {
    for (const config of ["../../wrangler.jsonc", "../wrangler.jsonc"]) {
      expect(read(config)).toContain('"not_found_handling": "404-page"');
    }
    const html = read("../public/404.html");
    expect(html).toContain("Page not found");
    expect(html).toContain('href="/verify.htm"');
    expect(html).not.toContain('<div id="root"');
  });

  it("keeps the relative verifier alias and lets Cloudflare canonicalize Security", () => {
    const redirects = read("../public/_redirects");
    // A custom rule here can oppose Cloudflare’s extensionless HTML routing.
    expect(redirects).not.toMatch(/^[ \t]*\/security(?:\.html|\/)?[ \t]+/m);
    expect(redirects).toMatch(/^\/verify \/verify\.htm 301$/m);
    expect(redirects).not.toMatch(/^\/verify\b[^\n]*\bhttp:\/\//m);
  });

  it("makes the consolidated and supplemental distribution notices discoverable", () => {
    const security = read("../public/security.html");
    expect(security).toContain('href="/THIRD-PARTY-NOTICES.txt"');
    expect(security).toContain('href="/OCR-WORKER-THIRD-PARTY-NOTICES.txt"');
    expect(security).toContain("docs/THIRD_PARTY_NOTICES.md");
  });

  it("ships defensive response headers and a nonindexed public diagnostic", () => {
    const headers = read("../public/_headers");
    expect(headers).toContain("X-Content-Type-Options: nosniff");
    expect(headers).toContain("X-Frame-Options: DENY");
    expect(headers).toContain("Referrer-Policy: no-referrer");
    expect(headers).toContain("/test.html");
    expect(read("../test.html")).toContain('content="noindex,nofollow"');
  });

  it("offers distinct page titles, descriptions, accessible JS fallback and PWA icons", () => {
    const home = read("../index.html"), verify = read("../verifier.html");
    expect(home).toContain("<title>QRed — Check or Seal Documents</title>");
    expect(verify).toContain("<title>QRed — Scan and Check a Document</title>");
    for (const page of [home, verify]) {
      expect(page).toMatch(/name="description"/);
      expect(page).toMatch(/property="og:title"/);
      expect(page).toMatch(/<noscript>/);
    }
    const manifest = JSON.parse(read("../public/manifest.json"));
    expect(manifest.orientation).toBeUndefined();
    expect(manifest.icons.some(icon => icon.purpose === "maskable")).toBe(true);
    expect(manifest.icons.some(icon => icon.sizes === "any")).toBe(true);
    for (const icon of manifest.icons) expect(read("../public/" + icon.src.slice(1)).length).toBeGreaterThan(0);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

const testHtmlPath = resolve(process.cwd(), "test.html");

describe("frontend/test.html diagnostic footer", () => {
  it("uses the package version and optional build revision, not a stale hardcoded label", () => {
    const html = readFileSync(testHtmlPath, "utf8");
    expect(html).toContain('id="appVersion">Build information loading</span>');
    expect(html).toContain('import { version as appVersion } from "./package.json";');
    expect(html).toContain("import.meta.env.QRED_BUILD_ID");
    expect(html).not.toContain("v1.0.11");
    expect(html).toContain(".app-version {");
    expect(html).toContain('aria-hidden="true">📷</div>');
  });
});

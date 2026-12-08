import { describe, expect, it } from "vitest";
import { createScanDiagnosticReport, scanDiagnosticModeEnabled } from "./scanDiagnosticReport.js";

describe("explicitly opted-in scanner diagnostics", () => {
  it("is disabled unless the URL has the exact developer switch", () => {
    expect(scanDiagnosticModeEnabled("")).toBe(false);
    expect(scanDiagnosticModeEnabled("?qredDebug=true")).toBe(false);
    expect(scanDiagnosticModeEnabled("?qredDebug=1")).toBe(true);
  });

  // Strict metadata allowlist: no payload, OCR text, key, URL, pixel,
  // device ID or raw exception may enter a report.
  it("serializes only allowlisted stages and coarse status with no document data", () => {
    const report = createScanDiagnosticReport();
    report.recordStage({ stage: "ordinary-qr", elapsedMs: 1.45,
      pixels: "SECRET PIXELS", text: "SECRET OCR", deviceId: "SECRET CAMERA", publicKey: "SECRET KEY",
      url: "SECRET URL", payload: "SECRET PAYLOAD", error: new Error("SECRET EXCEPTION") });
    report.recordStage({ stage: "constructor", elapsedMs: 2, text: "SECRET" });
    report.recordResult({ status: "found-multiple", texts: ["SECRET SEAL"], text: "SECRET" });
    report.recordResult({ status: "SECRET STATUS", privateKey: "SECRET KEY" });
    report.recordError("camera", new Error("SECRET RAW ERROR"));
    report.recordError("SECRET ERROR");
    expect(report.snapshot()).toEqual({
      schema: "qred-scan-diagnostics-v1", mode: "local-opt-in", evidence: "metadata-only",
      events: [
        { type: "stage", stage: "ordinary-qr", elapsedMs: 1 },
        { type: "result", status: "found-multiple", timedOut: false },
        { type: "error", code: "camera" }
      ]
    });
    expect(JSON.stringify(report.snapshot())).not.toMatch(/SECRET|deviceId|publicKey|texts|privateKey/);
  });

  it("bounds the size of a long camera session", () => {
    const report = createScanDiagnosticReport();
    for (let i = 0; i < 200; i++) report.recordStage({ stage: "page-aligned", elapsedMs: i });
    const snapshot = report.snapshot();
    expect(snapshot.events).toHaveLength(60);
    expect(snapshot.events[0].elapsedMs).toBe(140);
    const copy = snapshot.events;
    copy[0].stage = "sneaky";
    expect(report.snapshot().events[0].stage).toBe("page-aligned");
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import { diffScanResults } from "./diff.js";
import type { ScanResult } from "./types.js";

function result(targetId: string[] , scanId: string): ScanResult {
  return {
    schemaVersion: "1.0.0",
    scanId,
    domain: "test",
    provider: "test",
    targetPath: "fixture.pptx",
    targetHash: "hash",
    scannedAt: "2026-12-02T00:00:00.000Z",
    summary: { targetCount: 1, errorCount: 1, warningCount: 0, infoCount: 0 },
    units: [],
    anomalies: [{
      id: `anomaly-${scanId}`,
      code: "TEST",
      severity: "error",
      unitIndex: 1,
      targetIds: targetId,
      message: "test",
      evidence: {}
    }]
  };
}

test("diff keeps target ID boundaries collision-free", () => {
  const diff = diffScanResults(result(["s1-sh1|s1-sh2"], "before"), result(["s1-sh1", "s1-sh2"], "after"));
  assert.equal(diff.persisted.length, 0);
  assert.equal(diff.resolved.length, 1);
  assert.equal(diff.regressed.length, 1);
});

test("diff recommends rollback when an error is replaced by a new error", () => {
  const diff = diffScanResults(result(["s1-sh1"], "before"), result(["s1-sh2"], "after"));
  assert.equal(diff.resolved.length, 1);
  assert.equal(diff.regressed.length, 1);
  assert.equal(diff.rollbackRecommended, true);
});

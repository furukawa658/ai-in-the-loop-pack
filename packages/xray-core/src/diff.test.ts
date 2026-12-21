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

test("diff distinguishes targetless anomalies by evidence identity", () => {
  const before = result([], "before");
  const after = result([], "after");
  before.anomalies[0]!.code = "BROKEN_RELATIONSHIP";
  before.anomalies[0]!.evidence = { relationshipId: "rId9", target: "word/media/old.png" };
  after.anomalies[0]!.code = "BROKEN_RELATIONSHIP";
  after.anomalies[0]!.evidence = { relationshipId: "rId10", target: "word/media/new.png" };

  const diff = diffScanResults(before, after);

  assert.equal(diff.persisted.length, 0);
  assert.equal(diff.resolved.length, 1);
  assert.equal(diff.regressed.length, 1);
});

test("spatial fallback does not ignore evidence identity", () => {
  const before = result(["old-target"], "before");
  const after = result(["new-target"], "after");
  before.anomalies[0]!.region = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
  after.anomalies[0]!.region = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
  before.anomalies[0]!.code = "BROKEN_RELATIONSHIP";
  after.anomalies[0]!.code = "BROKEN_RELATIONSHIP";
  before.anomalies[0]!.evidence = { relationshipId: "rId9" };
  after.anomalies[0]!.evidence = { relationshipId: "rId10" };

  const diff = diffScanResults(before, after);

  assert.equal(diff.persisted.length, 0);
  assert.equal(diff.resolved.length, 1);
  assert.equal(diff.regressed.length, 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import { runPatchLifecycle } from "./lifecycle.js";
import type { DiffResult, ScanResult, XrayPatchSet } from "./types.js";

function scan(id: string, anomalyIds: string[] = []): ScanResult {
  return {
    schemaVersion: "1.0.0",
    scanId: id,
    domain: "test",
    provider: "test",
    targetPath: "artifact.bin",
    targetHash: id,
    scannedAt: "2026-12-02T00:00:00.000Z",
    summary: { targetCount: 1, errorCount: anomalyIds.length, warningCount: 0, infoCount: 0 },
    units: [],
    anomalies: anomalyIds.map((anomalyId) => ({
      id: anomalyId,
      code: "TEST_ERROR",
      severity: "error",
      unitIndex: 1,
      targetIds: [`target-${anomalyId}`],
      message: "test",
      evidence: {}
    }))
  };
}

const patchSet: XrayPatchSet = {
  schemaVersion: "1.0.0",
  targetPath: "artifact.bin",
  targetHash: "base",
  patches: [{
    id: "patch-1",
    signature: "test:target",
    anomalyId: "base-error",
    op: "move",
    unitIndex: 1,
    targetId: "target-base-error",
    arguments: {},
    rationale: "test"
  }]
};

const limits = {
  maxAttempts: 1,
  maxPatches: 2,
  maxSourceBytes: 1_000,
  timeoutMs: 100,
  maxOutputExpansionRatio: 1.1
};

test("lifecycle converges after validated apply, rescan, and diff", async () => {
  let state = "base";
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits,
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async () => {
      state = "applied";
      return { hash: "after", size: 105 };
    },
    rescan: async () => scan("after", []),
    rollback: async () => {
      state = "base";
      return scan("base", ["base-error"]);
    },
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "applied");
  assert.equal(result.state, "converge");
  assert.equal(result.attempts, 1);
  assert.equal(state, "applied");
});

test("lifecycle rolls back a new regression", async () => {
  let state = "base";
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits,
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async () => {
      state = "applied";
      return { hash: "after", size: 105 };
    },
    rescan: async () => scan("after", ["new-error"]),
    rollback: async () => {
      state = "base";
      return scan("base", ["base-error"]);
    },
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rolled_back");
  assert.equal(result.state, "rollback");
  assert.equal(state, "base");
});

test("lifecycle rejects output expansion before accepting the patch", async () => {
  let rolledBack = false;
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits,
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async () => ({ hash: "after", size: 120 }),
    rescan: async () => scan("after", []),
    rollback: async () => {
      rolledBack = true;
      return scan("base", ["base-error"]);
    },
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rolled_back");
  assert.equal(result.reason.includes("expansion"), true);
  assert.equal(rolledBack, true);
});

test("lifecycle rejects too many patches before snapshot or apply", async () => {
  const oversized = { ...patchSet, patches: [...patchSet.patches, { ...patchSet.patches[0]!, id: "patch-2", signature: "test:target-2" }] };
  let touched = false;
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet: {
      ...oversized,
      patches: [...oversized.patches, { ...patchSet.patches[0]!, id: "patch-3", signature: "test:target-3" }]
    },
    source: { hash: "base", size: 100 },
    limits,
    validate: () => {
      touched = true;
      return { valid: true, issues: [] };
    },
    snapshot: async () => {
      touched = true;
      return { hash: "base", size: 100 };
    },
    apply: async () => ({ hash: "after", size: 100 }),
    rescan: async () => scan("after", []),
    rollback: async () => scan("base", ["base-error"]),
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rejected");
  assert.equal(touched, false);
  assert.ok(result.validation.issues.some((issue) => issue.code === "PATCH_COUNT_EXCEEDED"));
});

test("lifecycle rejects oversized sources before touching the adapter", async () => {
  let touched = false;
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 1_001 },
    limits: { ...limits, maxSourceBytes: 1_000 },
    validate: () => {
      touched = true;
      return { valid: true, issues: [] };
    },
    snapshot: async () => ({ hash: "base", size: 1_001 }),
    apply: async () => ({ hash: "after", size: 1_001 }),
    rescan: async () => scan("after", []),
    rollback: async () => scan("base", ["base-error"]),
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rejected");
  assert.equal(touched, false);
  assert.ok(result.validation.issues.some((issue) => issue.code === "SOURCE_SIZE_EXCEEDED"));
});

test("lifecycle rejects retries before creating a snapshot", async () => {
  let touched = false;
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits: { ...limits, maxAttempts: 2 },
    validate: () => {
      touched = true;
      return { valid: true, issues: [] };
    },
    snapshot: async () => {
      touched = true;
      return { hash: "base", size: 100 };
    },
    apply: async () => ({ hash: "after", size: 100 }),
    rescan: async () => scan("after", []),
    rollback: async () => scan("base", ["base-error"]),
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rejected");
  assert.equal(touched, false);
  assert.ok(result.validation.issues.some((issue) => issue.code === "ATTEMPT_LIMIT_UNSUPPORTED"));
});

test("lifecycle aborts a timed-out apply and rolls back", async () => {
  let rolledBack = false;
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits: { ...limits, timeoutMs: 10 },
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async (_snapshot, _attempt, signal) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
    rescan: async () => scan("after", []),
    rollback: async () => {
      rolledBack = true;
      return scan("base", ["base-error"]);
    },
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "rolled_back");
  assert.equal(result.state, "rollback");
  assert.equal(rolledBack, true);
  assert.match(result.reason, /exceeded 10ms/);
});

test("lifecycle fails when a recovery rollback does not restore the snapshot", async () => {
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits,
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async () => {
      throw new Error("disk failure");
    },
    rescan: async () => scan("after", []),
    rollback: async () => scan("not-base", ["base-error"]),
    requiresHumanReview: () => false
  });
  assert.equal(result.status, "failed");
  assert.equal(result.state, "failed");
  assert.match(result.reason, /did not restore the snapshot hash/);
});

test("lifecycle sends a non-regressing reviewed outcome to human review", async () => {
  const result = await runPatchLifecycle({
    baseScan: scan("base", ["base-error"]),
    patchSet,
    source: { hash: "base", size: 100 },
    limits,
    validate: () => ({ valid: true, issues: [] }),
    snapshot: async () => ({ hash: "base", size: 100 }),
    apply: async () => ({ hash: "after", size: 100 }),
    rescan: async () => scan("after", []),
    rollback: async () => scan("base", ["base-error"]),
    requiresHumanReview: (_diff: DiffResult) => true
  });
  assert.equal(result.status, "human_review");
  assert.equal(result.state, "human_review");
});

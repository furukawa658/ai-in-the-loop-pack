import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SlidePatchApplyResult } from "../src/patch.js";
import { findSafeMarginAnomalyId, runSafeMarginRepair } from "../src/extension-repair.js";
import { scanPptx } from "../src/scanner.js";
import { createFixturePptx } from "./fixture.js";

const margin = { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 };

async function fixtureScan(): Promise<{ temporary: string; scan: Awaited<ReturnType<typeof scanPptx>>; anomalyId: string }> {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-repair-ui-"));
  const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
  const scan = await scanPptx(targetPath, { includeHidden: true, safeMargin: margin });
  const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION");
  assert.ok(anomaly);
  return { temporary, scan, anomalyId: anomaly.id };
}

function appliedResult(status: SlidePatchApplyResult["status"], scan: Awaited<ReturnType<typeof scanPptx>>): SlidePatchApplyResult {
  return {
    schemaVersion: "1.0.0",
    status,
    state: status === "rolled_back" ? "rollback" : "converge",
    attempts: 1,
    targetPath: scan.targetPath,
    targetHash: scan.targetHash,
    validation: { valid: status !== "rejected", issues: [] },
    snapshot: { path: `${scan.targetPath}.snapshot`, hash: scan.targetHash, size: 1 },
    verificationScan: scan,
    reason: status === "rolled_back" ? "Verification introduced an error." : "done"
  };
}

test("finds a safe-margin anomaly from a recreated VS Code diagnostic", async () => {
  const fixture = await fixtureScan();
  try {
    const anomaly = fixture.scan.anomalies.find((candidate) => candidate.id === fixture.anomalyId);
    assert.ok(anomaly);
    const recreatedDiagnostic = {
      source: "SLIDEX-RAY",
      code: anomaly.code,
      message: `[${anomaly.code}] ${anomaly.message}`
    };
    assert.equal(findSafeMarginAnomalyId(fixture.scan, recreatedDiagnostic), fixture.anomalyId);
  } finally {
    await rm(fixture.temporary, { recursive: true, force: true });
  }
});

test("preview confirmation applies a deterministic safe-margin patch", async () => {
  const fixture = await fixtureScan();
  try {
    let preview = "";
    let applied = false;
    const result = await runSafeMarginRepair(fixture.scan, fixture.anomalyId, margin, {
      confirm: async (message) => {
        preview = message;
        return true;
      },
      apply: async (patchSet) => {
        applied = true;
        assert.equal(patchSet.patches[0]?.op, "move_shape");
        return appliedResult("applied", fixture.scan);
      }
    });
    assert.match(preview, /Move .+ on Slide \d+ from .+ to .+/);
    assert.equal(applied, true);
    assert.equal(result.status, "applied");
    assert.equal(result.notification, "info");
  } finally {
    await rm(fixture.temporary, { recursive: true, force: true });
  }
});

test("cancelling the preview does not apply a patch", async () => {
  const fixture = await fixtureScan();
  try {
    const result = await runSafeMarginRepair(fixture.scan, fixture.anomalyId, margin, {
      confirm: async () => false,
      apply: async () => {
        throw new Error("apply must not run");
      }
    });
    assert.equal(result.status, "cancelled");
    assert.equal(result.notification, "none");
  } finally {
    await rm(fixture.temporary, { recursive: true, force: true });
  }
});

test("apply failures produce an error notification result", async () => {
  const fixture = await fixtureScan();
  try {
    const result = await runSafeMarginRepair(fixture.scan, fixture.anomalyId, margin, {
      confirm: async () => true,
      apply: async () => {
        throw new Error("disk full");
      }
    });
    assert.equal(result.status, "failed");
    assert.equal(result.notification, "error");
    assert.match(result.message, /disk full/);
  } finally {
    await rm(fixture.temporary, { recursive: true, force: true });
  }
});

test("automatic rollback produces a warning notification result", async () => {
  const fixture = await fixtureScan();
  try {
    const result = await runSafeMarginRepair(fixture.scan, fixture.anomalyId, margin, {
      confirm: async () => true,
      apply: async () => appliedResult("rolled_back", fixture.scan)
    });
    assert.equal(result.status, "rolled_back");
    assert.equal(result.notification, "warning");
    assert.match(result.message, /rolled back/);
  } finally {
    await rm(fixture.temporary, { recursive: true, force: true });
  }
});

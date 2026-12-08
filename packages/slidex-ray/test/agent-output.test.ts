import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildPatches, compactDiff, compactJson, compactScan, parseDetail, selectShapes } from "../src/agent-output.js";
import { scanPptx } from "../src/scanner.js";
import { createFixturePptx } from "./fixture.js";

async function fixtureScan() {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-compact-"));
  try {
    return await scanPptx(await createFixturePptx(path.join(temporary, "fixture.pptx")));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

test("summary output is far smaller than the full report and omits the shape tree", async () => {
  const scan = await fixtureScan();
  const summary = compactScan(scan, { detail: "summary", maxAnomalies: 30, reportPath: "r.json" }) as Record<string, unknown>;
  assert.equal(summary.slides, scan.units.length);
  assert.equal("units" in summary, false);
  assert.equal(summary.reportPath, "r.json");
  assert.ok(compactJson(summary).length < compactJson(scan).length);
  const full = compactScan(scan, { detail: "full", maxAnomalies: 1 }) as Record<string, unknown>;
  assert.ok(Array.isArray(full.units));
});

test("maxAnomalies truncates and reports the omitted count, errors first", async () => {
  const scan = await fixtureScan();
  assert.ok(scan.anomalies.length >= 2);
  const out = compactScan(scan, { detail: "anomalies", maxAnomalies: 1 }) as { anomalies: { severity: string; evidence?: unknown }[]; omittedAnomalies: number };
  assert.equal(out.anomalies.length, 1);
  assert.equal(out.omittedAnomalies, scan.anomalies.length - 1);
  assert.ok(out.anomalies[0] && "evidence" in out.anomalies[0]);
  const rank = { error: 0, warning: 1, info: 2 } as const;
  const best = Math.min(...scan.anomalies.map((anomaly) => rank[anomaly.severity]));
  assert.equal(rank[out.anomalies[0]!.severity as keyof typeof rank], best);
});

test("selectShapes returns one slide, filters by id, and rejects unknown slides", async () => {
  const scan = await fixtureScan();
  const unit = scan.units[0]!;
  const out = selectShapes(scan, unit.index, { limit: 1 }) as { shapes: unknown[]; omittedShapes: number; shapeCount: number };
  assert.equal(out.shapeCount, unit.shapes.length);
  assert.equal(out.shapes.length, Math.min(1, unit.shapes.length));
  const one = selectShapes(scan, unit.index, { targetIds: [unit.shapes[0]!.id], limit: 10 }) as { shapes: { id: string }[] };
  assert.deepEqual(one.shapes.map((shape) => shape.id), [unit.shapes[0]!.id]);
  assert.throws(() => selectShapes(scan, 999, { limit: 1 }), /Slide 999 not found/);
});

test("compactDiff keeps counts and ids only", async () => {
  const scan = await fixtureScan();
  const out = compactDiff({
    schemaVersion: "1.0.0",
    baseScanId: "a",
    targetScanId: "b",
    resolved: scan.anomalies,
    persisted: [],
    regressed: [],
    rollbackRecommended: false,
    reason: "ok"
  }) as { counts: { resolved: number }; resolved: Record<string, unknown>[] };
  assert.equal(out.counts.resolved, scan.anomalies.length);
  assert.equal("evidence" in out.resolved[0]!, false);
});

test("buildPatches fills ids and signatures for inline patches", async () => {
  const scan = await fixtureScan();
  const [patch] = buildPatches(scan, [{ op: "move_shape", unitIndex: 1, targetId: "s1-sh1", arguments: { x: 0.1, y: 0.1 } }]);
  assert.equal(patch!.id, "patch-1");
  assert.match(patch!.signature, new RegExp(`^move_shape:${scan.targetHash}:1:s1-sh1$`));
  assert.equal(parseDetail("bogus"), "summary");
  assert.equal(parseDetail("full"), "full");
});

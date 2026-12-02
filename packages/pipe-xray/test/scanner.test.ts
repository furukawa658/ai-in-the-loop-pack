import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanWorkflow } from "../src/scanner.js";
import { createFixtureWorkflow } from "./fixture.js";

const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

test("normalizes GitHub Actions and reports unsafe workflow patterns", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-"));
  try {
    const targetPath = await createFixtureWorkflow(path.join(temporary, ".github", "workflows", "ci.yml"));
    const before = await readFile(targetPath);
    const result = await scanWorkflow(targetPath, { workspaceRoot: temporary });
    assert.equal(hash(await readFile(targetPath)), hash(before));
    assert.equal(result.units.length, 2);
    const jobShape = result.units[0]?.shapes.find((shape) => shape.id === "job-build");
    assert.ok(jobShape);
    assert.match(String(jobShape.metrics?.matrix), /"node":\[22,24\]/);
    assert.match(String(jobShape.metrics?.environment), /production/);
    assert.match(String(jobShape.metrics?.outputs), /artifact/);
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "job-build-step-1"));
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));
    for (const code of ["INVALID_NEEDS", "WORKFLOW_CYCLE", "UNPINNED_ACTION", "OVERBROAD_PERMISSIONS", "BROKEN_LOCAL_PATH", "CACHE_KEY_MISSING", "TIMEOUT_MISSING"]) {
      assert.ok(codes.has(code), code);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects malformed YAML and oversized workflow input", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-"));
  try {
    const fixture = path.join(temporary, "bad.yml");
    await import("node:fs/promises").then(({ writeFile }) => writeFile(fixture, "jobs:\n  build: [", "utf8"));
    await assert.rejects(scanWorkflow(fixture), /invalid yaml/i);
    await import("node:fs/promises").then(({ writeFile }) => writeFile(fixture, "x".repeat(2_000), "utf8"));
    await assert.rejects(scanWorkflow(fixture, { maxBytes: 100 }), /size limit/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

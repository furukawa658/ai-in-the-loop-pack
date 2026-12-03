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

test("reports the v0.2 security rules and honors inline suppression", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-"));
  try {
    const targetPath = path.join(temporary, ".github", "workflows", "security.yml");
    await import("node:fs/promises").then(async ({ mkdir, writeFile }) => {
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, `name: Security
on: [pull_request, pull_request_target]
jobs:
  privileged:
    runs-on: self-hosted
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v3
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@ABCDEF0123456789ABCDEF0123456789ABCDEF01
      - run: echo "\${{ github.event.issue.title }}"
      - run: echo "\${{ secrets.DEPLOY_TOKEN }}"
  external:
    uses: org/repo/.github/workflows/deploy.yml@0123456789012345678901234567890123456789
    secrets: inherit
  suppressed:
    runs-on: ubuntu-20.04
    timeout-minutes: 5
    steps:
      # pipexray-ignore: PIPEX-SEC-001
      - run: echo "\${{ github.event.comment.body }}"
`, "utf8");
    });

    const result = await scanWorkflow(targetPath, { workspaceRoot: temporary });
    const codes = result.anomalies.map((anomaly) => anomaly.code);
    for (const code of ["PIPEX-SEC-001", "PIPEX-SEC-002", "PIPEX-SEC-003", "PIPEX-SEC-004", "PIPEX-SEC-005", "PIPEX-OPS-001"]) {
      assert.ok(codes.includes(code), code);
    }
    assert.equal(codes.filter((code) => code === "PIPEX-SEC-001").length, 1);
    assert.ok(result.anomalies.some((anomaly) => anomaly.code === "UNPINNED_ACTION" && anomaly.evidence.uses === "actions/setup-node@ABCDEF0123456789ABCDEF0123456789ABCDEF01"));
    const injection = result.anomalies.find((anomaly) => anomaly.code === "PIPEX-SEC-001");
    assert.ok(injection);
    assert.ok(injection.remediationHint?.length);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("applies .pipexray.yml rule disablement and severity overrides", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-"));
  try {
    const targetPath = await createFixtureWorkflow(path.join(temporary, ".github", "workflows", "ci.yml"));
    await import("node:fs/promises").then(async ({ readFile, writeFile }) => {
      const workflow = (await readFile(targetPath, "utf8")).replace("permissions: write-all", "# pipexray-ignore: OVERBROAD_PERMISSIONS\npermissions: write-all");
      await writeFile(targetPath, workflow, "utf8");
      await writeFile(
        path.join(temporary, ".pipexray.yml"),
        "rules:\n  UNPINNED_ACTION: false\n  TIMEOUT_MISSING:\n    severity: info\n",
        "utf8"
      );
    });
    const result = await scanWorkflow(targetPath, { workspaceRoot: temporary });
    assert.equal(result.anomalies.some((anomaly) => anomaly.code === "UNPINNED_ACTION"), false);
    assert.equal(result.anomalies.some((anomaly) => anomaly.code === "OVERBROAD_PERMISSIONS"), false);
    assert.ok(result.anomalies.some((anomaly) => anomaly.code === "TIMEOUT_MISSING" && anomaly.severity === "info"));
    assert.ok(result.summary.infoCount >= 1);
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
    await import("node:fs/promises").then(({ writeFile }) => writeFile(path.join(temporary, ".pipexray.yml"), "rules:\n  UNKNOWN_RULE: false\n", "utf8"));
    await createFixtureWorkflow(path.join(temporary, ".github", "workflows", "valid.yml"));
    await assert.rejects(scanWorkflow(path.join(temporary, ".github", "workflows", "valid.yml"), { workspaceRoot: temporary }), /unknown rule code/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

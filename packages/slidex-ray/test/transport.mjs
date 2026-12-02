import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFixturePptx } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageManifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
const fixtureDir = await mkdtemp(path.join(os.tmpdir(), "slidex-transport-"));

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function patchSetFor(scan) {
  const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION");
  assert.ok(anomaly);
  const targetId = anomaly.targetIds[0];
  assert.ok(targetId);
  return {
    schemaVersion: "1.0.0",
    targetPath: scan.targetPath,
    targetHash: scan.targetHash,
    patches: [{
      id: "transport-patch",
      signature: `move_shape:${anomaly.unitIndex}:${targetId}`,
      anomalyId: anomaly.id,
      op: "move_shape",
      unitIndex: anomaly.unitIndex,
      targetId,
      arguments: { x: 0.05, y: 0.79 },
      rationale: "Move the margin warning shape inside the safe area."
    }]
  };
}

function createMcpClient() {
  const child = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], {
    stdio: ["pipe", "pipe", "inherit"]
  });
  const pending = new Map();
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  input.on("line", (line) => {
    const payload = JSON.parse(line);
    const handler = pending.get(payload.id);
    if (handler) {
      pending.delete(payload.id);
      handler(payload);
    }
  });
  let nextId = 1;

  return {
    request(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 10_000);
        pending.set(id, (payload) => {
          clearTimeout(timeout);
          resolve(payload);
        });
      });
    },
    close() {
      input.close();
      child.kill();
    }
  };
}

try {
  const pptxPath = await createFixturePptx(path.join(fixtureDir, "transport.pptx"));
  const { stdout } = await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "scan",
    pptxPath
  ]);
  const cliResult = JSON.parse(stdout);

  const client = createMcpClient();
  try {
    const initialized = await client.request("initialize", {});
    assert.equal(initialized.result.serverInfo.name, "slidex-ray");
    assert.equal(initialized.result.serverInfo.version, packageManifest.version);
    const tools = await client.request("tools/list", {});
    for (const name of ["slidex_scan", "slidex_apply_patch", "slidex_rollback", "slidex_heal"]) {
      assert.ok(tools.result.tools.some((tool) => tool.name === name), `Missing MCP tool ${name}`);
    }
    const scanResponse = await client.request("tools/call", {
      name: "slidex_scan",
      arguments: { filePath: pptxPath }
    });
    const mcpResult = JSON.parse(scanResponse.result.content[0].text);

    assert.equal(mcpResult.summary.targetCount, cliResult.summary.targetCount);
    assert.deepEqual(
      mcpResult.anomalies.map((anomaly) => anomaly.code).sort(),
      cliResult.anomalies.map((anomaly) => anomaly.code).sort()
    );

    const beforePath = path.join(fixtureDir, "before.json");
    const afterPath = path.join(fixtureDir, "after.json");
    await writeFile(beforePath, JSON.stringify(cliResult), "utf8");
    await writeFile(afterPath, JSON.stringify(mcpResult), "utf8");
    const diffProcess = await execFileAsync(process.execPath, [
      path.join(packageRoot, "dist", "cli.cjs"),
      "diff",
      beforePath,
      afterPath
    ]);
    const diff = JSON.parse(diffProcess.stdout);
    assert.equal(diff.regressed.length, 0);
    assert.equal(diff.rollbackRecommended, false);

    const sourceBytes = await readFile(pptxPath);
    const sourceHash = sha256(sourceBytes);
    const cliPatchPath = path.join(fixtureDir, "cli-patch.json");
    const cliSnapshotPath = path.join(fixtureDir, "cli-snapshot.pptx");
    await writeFile(cliPatchPath, JSON.stringify(patchSetFor(cliResult)), "utf8");
    const applyProcess = await execFileAsync(process.execPath, [
      path.join(packageRoot, "dist", "cli.cjs"),
      "apply-patch",
      beforePath,
      cliPatchPath,
      "--snapshot",
      cliSnapshotPath
    ]);
    const cliApply = JSON.parse(applyProcess.stdout);
    assert.equal(cliApply.status, "applied");
    assert.equal(cliApply.snapshot.hash, sourceHash);
    assert.equal(cliApply.targetHash, sha256(await readFile(pptxPath)));
    assert.equal(cliApply.snapshot.path, cliSnapshotPath);

    const cliApplyPath = path.join(fixtureDir, "cli-apply-result.json");
    await writeFile(cliApplyPath, JSON.stringify(cliApply), "utf8");
    const cliRollbackProcess = await execFileAsync(process.execPath, [
      path.join(packageRoot, "dist", "cli.cjs"),
      "rollback",
      cliApplyPath
    ]);
    const cliRollback = JSON.parse(cliRollbackProcess.stdout);
    assert.equal(cliRollback.status, "rolled_back");
    assert.equal(cliRollback.targetHash, sourceHash);
    assert.equal(sha256(await readFile(pptxPath)), sourceHash);

    const mcpPatchPath = path.join(fixtureDir, "mcp-patch.json");
    const mcpSnapshotPath = path.join(fixtureDir, "mcp-snapshot.pptx");
    await writeFile(mcpPatchPath, JSON.stringify(patchSetFor(mcpResult)), "utf8");
    const mcpApplyResponse = await client.request("tools/call", {
      name: "slidex_apply_patch",
      arguments: {
        baseReportPath: afterPath,
        patchSetPath: mcpPatchPath,
        snapshotPath: mcpSnapshotPath
      }
    });
    const mcpApply = JSON.parse(mcpApplyResponse.result.content[0].text);
    assert.equal(mcpApply.status, "applied");
    assert.deepEqual(Object.keys(mcpApply).sort(), Object.keys(cliApply).sort());
    const mcpApplyPath = path.join(fixtureDir, "mcp-apply-result.json");
    await writeFile(mcpApplyPath, JSON.stringify(mcpApply), "utf8");
    const mcpRollbackResponse = await client.request("tools/call", {
      name: "slidex_rollback",
      arguments: { applyResultPath: mcpApplyPath }
    });
    const mcpRollback = JSON.parse(mcpRollbackResponse.result.content[0].text);
    assert.equal(mcpRollback.status, cliRollback.status);
    assert.equal(mcpRollback.targetHash, sourceHash);

    const cliHealProcess = await execFileAsync(process.execPath, [
      path.join(packageRoot, "dist", "cli.cjs"),
      "heal",
      beforePath,
      cliPatchPath,
      "--max-attempts",
      "1",
      "--snapshot",
      path.join(fixtureDir, "cli-heal-snapshot.pptx")
    ]);
    const cliHeal = JSON.parse(cliHealProcess.stdout);
    assert.equal(cliHeal.status, "applied");
    const cliHealPath = path.join(fixtureDir, "cli-heal-result.json");
    await writeFile(cliHealPath, JSON.stringify(cliHeal), "utf8");
    await execFileAsync(process.execPath, [
      path.join(packageRoot, "dist", "cli.cjs"),
      "rollback",
      cliHealPath
    ]);

    const tooManyAttempts = await client.request("tools/call", {
      name: "slidex_heal",
      arguments: {
        baseReportPath: afterPath,
        patchSetPath: mcpPatchPath,
        snapshotPath: path.join(fixtureDir, "unused-heal-snapshot.pptx"),
        maxAttempts: 2
      }
    });
    assert.equal(tooManyAttempts.result.isError, true);
    const errorPayload = JSON.parse(tooManyAttempts.result.content[0].text);
    assert.equal(errorPayload.code, "SLIDEX_TOOL_ERROR");
    assert.match(errorPayload.message, /exactly one patch attempt/);

    const mcpHealResponse = await client.request("tools/call", {
      name: "slidex_heal",
      arguments: {
        baseReportPath: afterPath,
        patchSetPath: mcpPatchPath,
        snapshotPath: path.join(fixtureDir, "mcp-heal-snapshot.pptx"),
        maxAttempts: 1
      }
    });
    const mcpHeal = JSON.parse(mcpHealResponse.result.content[0].text);
    assert.equal(mcpHeal.status, "applied");
    const mcpHealPath = path.join(fixtureDir, "mcp-heal-result.json");
    await writeFile(mcpHealPath, JSON.stringify(mcpHeal), "utf8");
    const mcpHealRollbackResponse = await client.request("tools/call", {
      name: "slidex_rollback",
      arguments: { applyResultPath: mcpHealPath }
    });
    const mcpHealRollback = JSON.parse(mcpHealRollbackResponse.result.content[0].text);
    assert.equal(mcpHealRollback.status, "rolled_back");
    assert.equal(mcpHealRollback.targetHash, sourceHash);
  } finally {
    client.close();
  }

  console.log(JSON.stringify({
    status: "passed",
    targetCount: cliResult.summary.targetCount,
    anomalyCount: cliResult.anomalies.length
  }));
} finally {
  await rm(fixtureDir, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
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
  const visualPath = path.join(fixtureDir, "visual.png");
  const visualRows = [];
  for (let y = 0; y < 4; y += 1) {
    const row = Buffer.alloc(1 + 4 * 3);
    for (let x = 0; x < 4; x += 1) row.set([120, 120, 120], 1 + x * 3);
    visualRows.push(row);
  }
  const visualCrc = (bytes) => {
    let value = 0xffffffff;
    for (const byte of bytes) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return (value ^ 0xffffffff) >>> 0;
  };
  const visualChunk = (type, data) => {
    const typeBytes = Buffer.from(type, "ascii");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(visualCrc(Buffer.concat([typeBytes, data])));
    return Buffer.concat([length, typeBytes, data, checksum]);
  };
  const visualHeader = Buffer.alloc(13);
  visualHeader.writeUInt32BE(4, 0);
  visualHeader.writeUInt32BE(4, 4);
  visualHeader[8] = 8;
  visualHeader[9] = 2;
  await writeFile(visualPath, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    visualChunk("IHDR", visualHeader),
    visualChunk("IDAT", deflateSync(Buffer.concat(visualRows))),
    visualChunk("IEND", Buffer.alloc(0))
  ]));
  const { stdout: visualCliStdout } = await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "visual",
    visualPath
  ]);
  const visualCliResult = JSON.parse(visualCliStdout);
  assert.equal(visualCliResult.provider, "pngjs-local");
  const { stdout: partialCliStdout } = await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "scan",
    pptxPath,
    "--profile",
    "partial"
  ]);
  const partialCliResult = JSON.parse(partialCliStdout);
  assert.equal(partialCliResult.profile, "partial");
  assert.equal(partialCliResult.anomalies.some((anomaly) => anomaly.code === "TEXT_BOX_TIGHT"), false);

  const client = createMcpClient();
  try {
    const initialized = await client.request("initialize", {});
    assert.equal(initialized.result.serverInfo.name, "slidex-ray");
    assert.equal(initialized.result.serverInfo.version, packageManifest.version);
    const tools = await client.request("tools/list", {});
    assert.match(initialized.result.instructions, /slidex_scan/);
    for (const name of ["slidex_scan", "slidex_scan_visual", "slidex_get_shapes", "slidex_plan_patch", "slidex_apply_patch", "slidex_rollback", "slidex_heal"]) {
      assert.ok(tools.result.tools.some((tool) => tool.name === name), `Missing MCP tool ${name}`);
    }
    const scanTool = tools.result.tools.find((tool) => tool.name === "slidex_scan");
    assert.deepEqual(scanTool.inputSchema.properties.profile.enum, ["presentation", "plan", "partial"]);
    const scanResponse = await client.request("tools/call", {
      name: "slidex_scan",
      arguments: { filePath: pptxPath, maxAnomalies: 500 }
    });
    const mcpResult = JSON.parse(scanResponse.result.content[0].text);

    assert.equal(mcpResult.profile, "presentation");
    assert.equal(mcpResult.summary.targetCount, cliResult.summary.targetCount);
    assert.deepEqual(
      mcpResult.anomalies.map((anomaly) => anomaly.code).sort(),
      cliResult.anomalies.map((anomaly) => anomaly.code).sort()
    );

    assert.equal(mcpResult.units, undefined);
    assert.ok(scanResponse.result.content[0].text.length < stdout.length, "summary must be smaller than the full CLI report");
    assert.ok(!scanResponse.result.content[0].text.includes("\n"), "MCP JSON must be compact");
    const visualResponse = await client.request("tools/call", {
      name: "slidex_scan_visual",
      arguments: { imagePaths: [visualPath], reportPath: path.join(fixtureDir, "visual-report.json") }
    });
    const visualResult = JSON.parse(visualResponse.result.content[0].text);
    assert.equal(visualResult.provider, "pngjs-local");
    assert.ok(visualResult.reportPath.endsWith("visual-report.json"));
    const partialResponse = await client.request("tools/call", {
      name: "slidex_scan",
      arguments: { filePath: pptxPath, profile: "partial", detail: "anomalies" }
    });
    const partialResult = JSON.parse(partialResponse.result.content[0].text);
    assert.equal(partialResult.profile, "partial");
    assert.equal(partialResult.anomalies.some((anomaly) => anomaly.code === "TEXT_BOX_TIGHT"), false);
    assert.ok(partialResult.anomalies.every((anomaly) => anomaly.evidence?.profile === "partial"));
    assert.notEqual(partialResult.reportPath, mcpResult.reportPath);

    const beforePath = path.join(fixtureDir, "before.json");
    const afterPath = mcpResult.reportPath;
    await writeFile(beforePath, JSON.stringify(cliResult), "utf8");
    const savedReport = JSON.parse(await readFile(afterPath, "utf8"));
    assert.equal(savedReport.units.length, cliResult.units.length);

    const profileMismatchResponse = await client.request("tools/call", {
      name: "slidex_diff_scans",
      arguments: { baseReportPath: beforePath, targetReportPath: partialResult.reportPath }
    });
    assert.equal(profileMismatchResponse.result.isError, true);
    const profileMismatch = JSON.parse(profileMismatchResponse.result.content[0].text);
    assert.match(profileMismatch.message, /different profiles/);

    const shapesResponse = await client.request("tools/call", {
      name: "slidex_get_shapes",
      arguments: { reportPath: afterPath, slide: cliResult.units[0].index, limit: 1 }
    });
    const shapes = JSON.parse(shapesResponse.result.content[0].text);
    assert.equal(shapes.shapes.length, 1);
    assert.equal(shapes.shapeCount, cliResult.units[0].shapes.length);

    const planResponse = await client.request("tools/call", {
      name: "slidex_plan_patch",
      arguments: { reportPath: afterPath }
    });
    const plan = JSON.parse(planResponse.result.content[0].text);
    assert.ok(plan.plannedCount >= 1);
    const plannedPatchSet = JSON.parse(await readFile(plan.patchSetPath, "utf8"));
    const plannedOperations = new Set(plannedPatchSet.patches.map((patch) => patch.op));
    assert.ok(plannedOperations.has("move_shape"));
    assert.ok(plannedOperations.has("set_font_family"));
    assert.ok(plannedOperations.has("normalize_table_borders"));
    assert.ok(plannedOperations.has("set_chart_zero_baseline"));
    assert.equal(new Set(plannedPatchSet.patches.map((patch) => patch.signature)).size, plannedPatchSet.patches.length);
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
    await writeFile(mcpPatchPath, JSON.stringify(patchSetFor(savedReport)), "utf8");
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
    assert.equal(mcpApply.verification.units, undefined);
    assert.equal(mcpApply.diff.counts.regressed, 0);
    assert.ok(mcpApply.applyResultPath);
    const mcpRollbackResponse = await client.request("tools/call", {
      name: "slidex_rollback",
      arguments: { applyResultPath: mcpApply.applyResultPath }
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
    const mcpHealRollbackResponse = await client.request("tools/call", {
      name: "slidex_rollback",
      arguments: { applyResultPath: mcpHeal.applyResultPath }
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

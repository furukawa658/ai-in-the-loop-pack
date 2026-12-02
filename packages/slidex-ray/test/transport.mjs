import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFixturePptx } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = await mkdtemp(path.join(os.tmpdir(), "slidex-transport-"));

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
    const tools = await client.request("tools/list", {});
    assert.ok(tools.result.tools.some((tool) => tool.name === "slidex_scan"));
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

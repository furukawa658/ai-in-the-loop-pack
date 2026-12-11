import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "cli.cjs");
const mcp = path.join(root, "dist", "mcp.cjs");
const directory = await mkdtemp(path.join(tmpdir(), "python-xray-transport-"));
try {
  const source = path.join(directory, "worker.py");
  await writeFile(source, "import time\n\nasync def poll():\n    time.sleep(0.1)\n", "utf8");
  const cliResult = spawnSync(process.execPath, [cli, "scan", source], { encoding: "utf8" });
  assert.equal(cliResult.status, 0, cliResult.stderr);
  const cliReport = JSON.parse(cliResult.stdout);
  assert.equal(cliReport.provider, "python-xray");
  assert.ok(cliReport.anomalies.some((item) => item.code === "PY-006"));

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pythonx_scan", arguments: { path: source } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pythonx_heal", arguments: { path: source, maxRounds: 3 } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "pythonx_heal", arguments: { path: source, maxRounds: 3 } } }
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";
  const mcpResult = spawnSync(process.execPath, [mcp], {
    encoding: "utf8",
    input: requests,
    env: { ...process.env, PYTHON_XRAY_WORKSPACE_ROOT: directory }
  });
  assert.equal(mcpResult.status, 0, mcpResult.stderr);
  const responses = mcpResult.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses[0].result.serverInfo.name, "python-xray");
  assert.equal(responses[1].result.tools.length, 5);
  const firstScan = JSON.parse(responses[2].result.content[0].text);
  const firstHeal = JSON.parse(responses[3].result.content[0].text);
  const secondHeal = JSON.parse(responses[4].result.content[0].text);
  assert.ok(firstScan.anomalies.some((item) => item.code === "PY-006"));
  assert.equal(firstHeal.totalApplied > 0, true);
  assert.equal(secondHeal.totalApplied, 0);
  assert.match(await readFile(source, "utf8"), /import asyncio/);
  console.log(JSON.stringify({ cli: cliReport.summary, tools: responses[1].result.tools.map((item) => item.name), heal: [firstHeal.totalApplied, secondHeal.totalApplied] }, null, 2));
} finally {
  await rm(directory, { recursive: true, force: true });
}

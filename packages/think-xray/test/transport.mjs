import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "cli.cjs");
const mcp = path.join(root, "dist", "mcp.cjs");
const workspace = await mkdtemp(path.join(tmpdir(), "think-xray-transport-"));
try {
  const cliResult = spawnSync(process.execPath, [cli, "scan", workspace], { encoding: "utf8" });
  assert.equal(cliResult.status, 0, cliResult.stderr);
  const cliReport = JSON.parse(cliResult.stdout);
  assert.equal(cliReport.provider, "think-xray");
  assert.equal(cliReport.cognitiveStatus, "HEALTHY");

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "thinkx_anchor", arguments: { goal: "Resolve queue race", taskKind: "fix", allowedPaths: ["src/worker/"], invariants: ["Keep FIFO ordering"] } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "thinkx_hypothesize", arguments: { statement: "Missing await", verificationPlan: "node --test", fallbackPlan: "Inspect lock release" } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "thinkx_record_event", arguments: { eventType: "edit", filePath: "src/worker/consumer.ts", lineStart: 12, lineEnd: 18, contentSnippet: "await lock.release();", hadPriorRead: true } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "thinkx_scan", arguments: {} } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "thinkx_checkpoint", arguments: { progressSummary: "Verified one in-scope edit", rejectedHypotheses: [], remainingRisks: ["Run the verification command"] } } }
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";

  const mcpResult = spawnSync(process.execPath, [mcp], {
    encoding: "utf8",
    input: requests,
    env: { ...process.env, THINK_XRAY_WORKSPACE_ROOT: workspace }
  });
  assert.equal(mcpResult.status, 0, mcpResult.stderr);
  const responses = mcpResult.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses[0].result.serverInfo.name, "think-xray");
  assert.deepEqual(responses[1].result.tools.map((tool) => tool.name), [
    "thinkx_anchor",
    "thinkx_hypothesize",
    "thinkx_record_event",
    "thinkx_scan",
    "thinkx_checkpoint"
  ]);
  const anchor = JSON.parse(responses[2].result.content[0].text);
  const hypothesis = JSON.parse(responses[3].result.content[0].text);
  const editScan = JSON.parse(responses[4].result.content[0].text);
  const scan = JSON.parse(responses[5].result.content[0].text);
  const checkpoint = JSON.parse(responses[6].result.content[0].text);
  assert.equal(anchor.anchor.goal, "Resolve queue race");
  assert.equal(hypothesis.hypothesis.status, "active");
  assert.equal(editScan.cognitiveStatus, "HEALTHY");
  assert.equal(scan.snapshot.totalEditSteps, 1);
  assert.equal(checkpoint.checkpoint.stepCountAtCheckpoint, 1);
  console.log(JSON.stringify({ cli: cliReport.cognitiveStatus, tools: responses[1].result.tools.map((tool) => tool.name) }, null, 2));
} finally {
  await rm(workspace, { recursive: true, force: true });
}

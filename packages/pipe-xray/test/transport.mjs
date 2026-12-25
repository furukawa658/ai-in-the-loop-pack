import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFixtureWorkflow } from "../dist-ts/test/fixture.js";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "pipe-xray-transport-"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function client() {
  const child = spawn(process.execPath, [path.join(root, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  input.on("line", (line) => { const payload = JSON.parse(line); pending.get(payload.id)?.(payload); pending.delete(payload.id); });
  let id = 0;
  return { request(method, params) { const requestId = ++id; child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`); return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error("MCP timeout")), 10_000); pending.set(requestId, (payload) => { clearTimeout(timer); resolve(payload); }); }); }, close() { input.close(); child.kill(); } };
}
try {
  const file = await createFixtureWorkflow(path.join(temporary, ".github", "workflows", "ci.yml"));
  const before = await readFile(file);
  const cli = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "scan", file, "--workspace", temporary])).stdout);
  const sarif = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "scan", file, "--workspace", temporary, "--format", "sarif"])).stdout);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].results.length, cli.anomalies.length);
  const mcp = client();
  try {
    await mcp.request("initialize", {});
    const listed = await mcp.request("tools/list", {});
    assert.ok(listed.result.tools.some((tool) => tool.name === "pipex_scan"));
    const response = await mcp.request("tools/call", { name: "pipex_scan", arguments: { filePath: file, workspaceRoot: temporary } });
    const remote = JSON.parse(response.result.content[0].text);
    assert.deepEqual(remote.anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort());
    const workspace = await mcp.request("tools/call", { name: "pipex_scan_workspace", arguments: { workspaceRoot: temporary } });
    const workspaceResult = JSON.parse(workspace.result.content[0].text);
    assert.equal(workspaceResult.scannedCount, 1);
    assert.ok(listed.result.tools.some((tool) => tool.name === "pipex_explain_rule"));
    const explanation = await mcp.request("tools/call", { name: "pipex_explain_rule", arguments: { ruleId: "PIPEX-SEC-001" } });
    assert.equal(JSON.parse(explanation.result.content[0].text).cwe, "CWE-78");
    const trace = await mcp.request("tools/call", { name: "pipex_trace_dependency", arguments: { filePath: file, workspaceRoot: temporary, jobId: "build" } });
    assert.deepEqual(JSON.parse(trace.result.content[0].text).downstream, ["test"]);
    for (const name of ["pipex_compare_workflows", "pipex_fix_drift", "pipex_restore_drift_fix"]) assert.ok(listed.result.tools.some((tool) => tool.name === name), name);
    const single = await mcp.request("tools/call", { name: "pipex_compare_workflows", arguments: { workspaceRoot: temporary } });
    assert.equal(single.result.isError, true);
    const sibling = await createFixtureWorkflow(path.join(temporary, ".github", "workflows", "ci-copy.yml"));
    await writeFile(sibling, (await readFile(sibling, "utf8")).replace("timeout-minutes: 5", "timeout-minutes: 9"), "utf8");
    const drift = await mcp.request("tools/call", { name: "pipex_compare_workflows", arguments: { workspaceRoot: temporary, baselinePath: ".github/workflows/ci.yml" } });
    assert.deepEqual(JSON.parse(drift.result.content[0].text).settings.map((setting) => setting.settingKey), ["jobs.test.timeout-minutes"]);
    const cliDrift = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "drift", "--workspace", temporary, "--baseline", ".github/workflows/ci.yml"])).stdout);
    assert.equal(cliDrift.summary.fixableCount, 1);
  } finally { mcp.close(); }
  assert.equal(hash(await readFile(file)), hash(before));
  console.log(JSON.stringify({ status: "passed", anomalyCount: cli.anomalies.length }));
} finally { await rm(temporary, { recursive: true, force: true }); }

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-transport-"));
try {
  const sample = path.join(temp, "Sample.cs");
  await writeFile(sample, "public class A { string M() => service.GetAsync().Result; }", "utf8");
  const cli = spawnSync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "scan", sample], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.ok(report.anomalies.some((item) => item.code === "CS-001"));
  const invalidLimit = spawnSync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "scan-project", temp, "--max-files", "invalid"], { encoding: "utf8" });
  assert.equal(invalidLimit.status, 2);
  assert.match(invalidLimit.stderr, /max-files must be an integer/);

  const mcp = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "pipe"] });
  const responses = [];
  mcp.stdout.setEncoding("utf8");
  let buffer = "";
  const responseReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MCP response timeout")), 5000);
    mcp.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (;;) {
        const index = buffer.indexOf("\n");
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
        if (responses.some((item) => item.id === 2)) {
          clearTimeout(timer);
          resolve();
        }
      }
    });
    mcp.once("error", reject);
  });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  await responseReady;
  const tools = responses.find((item) => item.id === 2)?.result?.tools ?? [];
  assert.ok(tools.some((item) => item.name === "csx_scan_project"));
  assert.ok(tools.some((item) => item.name === "csx_inspect_structure"));
  assert.ok(tools.some((item) => item.name === "csx_verify_change"));
  const roslynMcp = spawnSync("dotnet", [path.join(packageRoot, "dist", "roslyn", "csharp-xray-roslyn.dll"), "mcp"], {
    input: `${JSON.stringify({ jsonrpc: "2.0", id: 10, method: "initialize", params: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} })}\n`,
    encoding: "utf8"
  });
  assert.equal(roslynMcp.status, 0, roslynMcp.stderr);
  const roslynResponses = roslynMcp.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const roslynTools = roslynResponses.find((item) => item.id === 11)?.result?.tools ?? [];
  assert.equal(roslynTools.length, 3);
  const sarif = spawnSync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "scan", sample, "--format", "sarif"], { encoding: "utf8" });
  assert.equal(sarif.status, 0, sarif.stderr);
  const sarifReport = JSON.parse(sarif.stdout);
  assert.equal(sarifReport.version, "2.1.0");
  assert.ok(sarifReport.runs[0].results.some((item) => item.ruleId === "CS-001"));
  mcp.kill();
  console.log(JSON.stringify({ cliAnomalies: report.anomalies.length, mcpTools: tools.length }));
} finally {
  await rm(temp, { recursive: true, force: true });
}

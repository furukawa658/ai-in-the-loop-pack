import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "blazor-xray-transport-"));
try {
  const sample = path.join(temp, "Sample.razor");
  await writeFile(sample, '@page "/sample"\n<button @onclick="Run">Run</button>', "utf8");
  const cli = spawnSync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "scan", sample], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(JSON.parse(cli.stdout).anomalies.some((item) => item.code === "BLZ-009"));

  const mcp = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "pipe"] });
  const responses = [];
  let buffer = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MCP response timeout")), 5000);
    mcp.stdout.setEncoding("utf8");
    mcp.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (;;) {
        const index = buffer.indexOf("\n");
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
        if (responses.some((item) => item.id === 2)) { clearTimeout(timer); resolve(); }
      }
    });
    mcp.once("error", reject);
  });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  await ready;
  const tools = responses.find((item) => item.id === 2)?.result?.tools ?? [];
  for (const name of ["blazorx_scan", "blazorx_heal", "blazorx_map", "blazorx_impact", "blazorx_scaffold"]) {
    assert.ok(tools.some((item) => item.name === name), name);
  }
  mcp.kill();
  console.log(JSON.stringify({ cliStatus: cli.status, mcpTools: tools.length }));
} finally {
  await rm(temp, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Run the bundle outside the repository so that a missing bundled dependency cannot be hidden by node_modules.
const isolated = await mkdtemp(path.join(os.tmpdir(), "a11yx-transport-"));
await cp(path.join(root, "dist"), path.join(isolated, "dist"), { recursive: true });
const sample = path.join(isolated, "sample.html");
await writeFile(sample, `<!doctype html><html lang="en"><head><title>t</title></head><body><img src="a.png"></body></html>`);

const child = spawn(process.execPath, [path.join(isolated, "dist", "mcp.cjs")], { cwd: isolated, stdio: ["pipe", "pipe", "inherit"] });
const reader = readline.createInterface({ input: child.stdout });
const pending = new Map();
let id = 0;
reader.on("line", (line) => {
  const response = JSON.parse(line);
  pending.get(response.id)?.(response);
  pending.delete(response.id);
});
const request = (method, params = {}) => new Promise((resolve, reject) => {
  const requestId = ++id;
  const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 20_000);
  pending.set(requestId, (response) => {
    clearTimeout(timer);
    resolve(response);
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
});

try {
  const initialized = await request("initialize");
  assert.equal(initialized.result.serverInfo.name, "a11y-xray");
  const listed = await request("tools/list");
  assert.deepEqual(listed.result.tools.map((tool) => tool.name).sort(), ["a11yx_diff_scans", "a11yx_probe", "a11yx_repair", "a11yx_scan"]);
  const scanned = await request("tools/call", { name: "a11yx_scan", arguments: { filePath: sample } });
  assert.notEqual(scanned.result.isError, true, scanned.result.content[0].text);
  const report = JSON.parse(scanned.result.content[0].text);
  assert.deepEqual(report.anomalies.map((item) => item.code), ["A11Y-AXE-image-alt"]);
  const refused = await request("tools/call", { name: "a11yx_scan", arguments: { filePath: sample, reportPath: sample } });
  assert.equal(refused.result.isError, true);
  console.log(JSON.stringify({ status: "passed" }));
} finally {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
  reader.close();
  await rm(isolated, { recursive: true, force: true, maxRetries: 5 });
}

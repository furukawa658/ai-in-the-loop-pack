import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "openapi-xray-transport-"));
try {
  const file = path.join(temporary, "openapi.yaml");
  await writeFile(file, `openapi: 3.1.0
info: { title: Transport, version: 1.0.0 }
paths:
  /items/{id}:
    get:
      responses:
        '200': { description: OK }
`, "utf8");
  const cliResult = await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "scan", file], { encoding: "utf8" }).catch((error) => error);
  const cli = JSON.parse(cliResult.stdout);
  assert.equal(cliResult.code, 1);
  assert.ok(cli.anomalies.some((item) => item.code === "OAPI-001"));

  const child = spawn(process.execPath, [path.join(root, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  let id = 0;
  const pending = new Map();
  input.on("line", (line) => {
    const payload = JSON.parse(line);
    pending.get(payload.id)?.(payload);
    pending.delete(payload.id);
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => reject(new Error("MCP timeout")), 10_000);
    pending.set(requestId, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
  });
  try {
    await request("initialize", {});
    const listed = await request("tools/list", {});
    assert.deepEqual(listed.result.tools.map((tool) => tool.name).sort(), ["openapi_check_drift", "openapi_heal", "openapi_probe", "openapi_scan", "openapi_scan_project", "openapi_slice"]);
    const response = await request("tools/call", { name: "openapi_scan", arguments: { filePath: file } });
    const mcp = JSON.parse(response.result.content[0].text);
    assert.deepEqual(mcp.anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort());
  } finally {
    child.kill();
    input.close();
  }
  console.log(JSON.stringify({ status: "passed", anomalyCount: cli.anomalies.length }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

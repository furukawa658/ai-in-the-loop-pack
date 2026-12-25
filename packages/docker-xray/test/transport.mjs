import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(root, "dist", "cli.cjs");
const temporary = await mkdtemp(path.join(os.tmpdir(), "docker-xray-transport-"));

function client(env) {
  const child = spawn(process.execPath, [path.join(root, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  const pending = new Map();
  let id = 0;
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
  return {
    request,
    async tool(name, args) {
      const response = await request("tools/call", { name, arguments: args });
      return { isError: response.result.isError === true, body: JSON.parse(response.result.content[0].text) };
    },
    close() {
      child.kill();
      input.close();
    }
  };
}

try {
  const workspace = path.join(temporary, "workspace");
  const outside = path.join(temporary, "outside");
  await mkdir(path.join(workspace, "service"), { recursive: true });
  await mkdir(outside, { recursive: true });
  const file = path.join(workspace, "Dockerfile");
  await writeFile(file, [
    "FROM node AS build",
    "COPY package.json ./",
    "RUN apt-get install -y curl",
    "FROM scratch",
    "COPY --from=biuld /app /app",
    ""
  ].join("\n"), "utf8");
  await writeFile(path.join(workspace, "service", "Containerfile"), "FROM scratch\n", "utf8");
  await writeFile(path.join(outside, "Dockerfile"), "FROM scratch\n", "utf8");

  const cli = JSON.parse((await exec(process.execPath, [cliPath, "scan", file, "--workspace", workspace])).stdout);
  assert.deepEqual(cli.anomalies.map((item) => item.code).sort(), ["DOCKERX-COPY-001", "DOCKERX-PIN-001", "DOCKERX-PIN-004", "DOCKERX-STAGE-001"]);
  const sarif = JSON.parse((await exec(process.execPath, [cliPath, "scan", file, "--workspace", workspace, "--format", "sarif"])).stdout);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].results.length, cli.anomalies.length);
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, "Dockerfile");
  const directory = JSON.parse((await exec(process.execPath, [cliPath, "scan", workspace])).stdout);
  assert.equal(directory.scannedCount, 2);
  const failing = await exec(process.execPath, [cliPath, "scan", file, "--fail-on-error"]).catch((error) => error);
  assert.equal(failing.code, 1);
  const rejected = await exec(process.execPath, [cliPath, "scan", path.join(outside, "Dockerfile"), "--workspace", workspace]).catch((error) => error);
  assert.equal(rejected.code, 2);
  assert.match(rejected.stderr, /DOCKERX_BOUNDARY/);
  const beforePath = path.join(workspace, "before.json");
  await exec(process.execPath, [cliPath, "scan", file, "--json", beforePath]);

  const mcp = client({ DOCKERX_WORKSPACE_ROOTS: [path.join(temporary, "unused"), workspace].join(path.delimiter) });
  try {
    const initialized = await mcp.request("initialize", {});
    assert.equal(initialized.result.serverInfo.name, "docker-xray");
    const listed = await mcp.request("tools/list", {});
    assert.deepEqual(listed.result.tools.map((tool) => tool.name), ["dockerx_scan", "dockerx_scan_workspace", "dockerx_diff_scans", "dockerx_explain_rule"]);
    const scanned = await mcp.tool("dockerx_scan", { filePath: file });
    assert.equal(scanned.isError, false);
    assert.deepEqual(scanned.body.anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort());
    const workspaceScan = await mcp.tool("dockerx_scan_workspace", {});
    assert.equal(workspaceScan.body.workspaceRoot, workspace);
    assert.equal(workspaceScan.body.scannedCount, 2);
    const diff = await mcp.tool("dockerx_diff_scans", { baseReportPath: beforePath, targetReportPath: beforePath });
    assert.equal(diff.body.persisted.length, cli.anomalies.length);
    assert.equal(diff.body.regressed.length, 0);
    const rule = await mcp.tool("dockerx_explain_rule", { ruleId: "dockerx-copy-001" });
    assert.match(rule.body.repair, /Report only/);

    for (const [name, args] of [
      ["dockerx_scan", { filePath: path.join(outside, "Dockerfile") }],
      ["dockerx_scan", { filePath: file, contextPath: temporary }],
      ["dockerx_scan", { filePath: path.join(outside, "Dockerfile"), workspaceRoot: outside }],
      ["dockerx_scan_workspace", { workspaceRoot: temporary }],
      ["dockerx_diff_scans", { baseReportPath: path.join(outside, "Dockerfile"), targetReportPath: beforePath }]
    ]) {
      const denied = await mcp.tool(name, args);
      assert.equal(denied.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.equal(denied.body.code, "DOCKERX_TOOL_ERROR");
      assert.match(denied.body.message, /DOCKERX_BOUNDARY/);
    }
    const unknown = await mcp.request("resources/list", {});
    assert.equal(unknown.error.code, -32601);
  } finally {
    mcp.close();
  }
  console.log(JSON.stringify({ status: "passed", anomalyCount: cli.anomalies.length }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

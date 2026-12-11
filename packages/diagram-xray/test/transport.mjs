import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-transport-"));
try {
  const file = path.join(temporary, "flow.mmd");
  await writeFile(file, "graph LR\nA[Input / source] ---> B[Save]\n", "utf8");
  const logicalGraph = path.join(temporary, "logical-graph.json");
  const composedFile = path.join(temporary, "composed.mmd");
  await writeFile(logicalGraph, JSON.stringify({ format: "mermaid", nodes: [{ id: "input", label: "Input" }, { id: "save", label: "Save" }], edges: [{ from: "input", to: "save" }] }), "utf8");
  const composedCli = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "compose", logicalGraph, "--out", composedFile])).stdout);
  assert.equal(composedCli.status, "compiled");
  assert.match(await readFile(composedFile, "utf8"), /^flowchart LR/);
  const composedDrawioFile = path.join(temporary, "composed.drawio");
  const composedDrawioCli = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "compose", logicalGraph, "--format", "drawio", "--out", composedDrawioFile])).stdout);
  assert.equal(composedDrawioCli.status, "compiled");
  assert.match(await readFile(composedDrawioFile, "utf8"), /<mxGraphModel/);
  const cli = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "scan", file])).stdout);
  const child = spawn(process.execPath, [path.join(root, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  let id = 0;
  const pending = new Map();
  input.on("line", (line) => { const payload = JSON.parse(line); pending.get(payload.id)?.(payload); pending.delete(payload.id); });
  const request = (method, params) => new Promise((resolve, reject) => { const requestId = ++id; const timer = setTimeout(() => reject(new Error("MCP timeout")), 10_000); pending.set(requestId, (payload) => { clearTimeout(timer); resolve(payload); }); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`); });
  try {
    await request("initialize", {});
    const listed = await request("tools/list", {});
    assert.ok(listed.result.tools.some((tool) => tool.name === "diagramx_compose"));
    assert.ok(listed.result.tools.some((tool) => tool.name === "diagramx_scan"));
    const composeResponse = await request("tools/call", { name: "diagramx_compose", arguments: { format: "mermaid", nodes: [{ id: "input", label: "Input" }, { id: "save", label: "Save" }], edges: [{ from: "input", to: "save" }] } });
    assert.equal(JSON.parse(composeResponse.result.content[0].text).status, "compiled");
    const drawioComposeResponse = await request("tools/call", { name: "diagramx_compose", arguments: { format: "drawio", nodes: [{ id: "input", label: "Input" }, { id: "save", label: "Save" }], edges: [{ from: "input", to: "save" }] } });
    assert.equal(JSON.parse(drawioComposeResponse.result.content[0].text).format, "drawio");
    const response = await request("tools/call", { name: "diagramx_scan", arguments: { filePath: file } });
    assert.deepEqual(JSON.parse(response.result.content[0].text).anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort());
  } finally { child.kill(); input.close(); }
  assert.match(await readFile(file, "utf8"), /Input \/ source/);
  console.log(JSON.stringify({ status: "passed", anomalyCount: cli.anomalies.length }));
} finally { await rm(temporary, { recursive: true, force: true }); }

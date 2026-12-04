import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "pdf-xray-transport-"));
try {
  const file = path.join(temporary, "sample.pdf");
  const pdf = await PDFDocument.create(); pdf.addPage(); pdf.setAuthor("C:\\Users\\sample"); await writeFile(file, await pdf.save());
  const cli = JSON.parse((await exec(process.execPath, [path.join(root, "dist", "cli.cjs"), "scan", file])).stdout);
  const child = spawn(process.execPath, [path.join(root, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const input = readline.createInterface({ input: child.stdout, terminal: false }); let id = 0; const pending = new Map(); input.on("line", (line) => { const payload = JSON.parse(line); pending.get(payload.id)?.(payload); pending.delete(payload.id); });
  const request = (method, params) => new Promise((resolve, reject) => { const requestId = ++id; const timer = setTimeout(() => reject(new Error("MCP timeout")), 10_000); pending.set(requestId, (payload) => { clearTimeout(timer); resolve(payload); }); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`); });
  try { await request("initialize", {}); const listed = await request("tools/list", {}); assert.ok(listed.result.tools.some((tool) => tool.name === "pdfx_scan")); const response = await request("tools/call", { name: "pdfx_scan", arguments: { filePath: file } }); assert.deepEqual(JSON.parse(response.result.content[0].text).anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort()); } finally { child.kill(); input.close(); }
  console.log(JSON.stringify({ status: "passed", anomalyCount: cli.anomalies.length }));
} finally { await rm(temporary, { recursive: true, force: true }); }

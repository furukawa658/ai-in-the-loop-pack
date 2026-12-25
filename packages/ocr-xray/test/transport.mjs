import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { exportVisualTargets } from "../dist-ts/src/actions.js";
import { redactSensitiveReport } from "../dist-ts/src/scanner.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const report = redactSensitiveReport({
  file: "sample.png",
  page_number: null,
  total_pages: null,
  engine: "Windows.Media.Ocr",
  language: "ja-JP+en-US",
  raw_text: "owner@example.com",
  corrected_text: "owner@example.com | owner@example.com",
  markdown: "| owner@example.com |\n",
  words: [],
  corrections: [],
  context_annotations: [],
  table_warnings: [],
  sensitive_matches: [{ kind: "email", text: "owner@example.com", bbox: { x: 0, y: 0, width: 100, height: 10 } }]
});
assert.equal(report.raw_text, "[REDACTED]");
assert.equal(report.corrected_text, "[REDACTED] | [REDACTED]");
assert.ok(!report.markdown.includes("owner@example.com"));
const symlinkRoot = await mkdtemp(path.join(tmpdir(), "ocr-xray-symlink-"));
try {
  const sourceRoot = path.join(symlinkRoot, "source");
  const outputRoot = path.join(symlinkRoot, "output");
  const outside = path.join(symlinkRoot, "outside");
  await mkdir(sourceRoot);
  await mkdir(outputRoot);
  await mkdir(outside);
  await symlink(outside, path.join(outputRoot, "nested"), "junction");
  await assert.rejects(
    exportVisualTargets([path.join(sourceRoot, "nested", "blocked.png")], sourceRoot, outputRoot),
    /Refusing to write outside the OCR output directory/
  );
} finally {
  await rm(symlinkRoot, { recursive: true, force: true });
}
const child = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    OCR_XRAY_EXTENSION_ROOT: packageRoot,
    OCR_XRAY_WORKSPACE_ROOT: packageRoot
  }
});
const lines = readline.createInterface({ input: child.stdout });
let nextId = 1;
async function request(method, params = {}) {
  const id = nextId++;
  const response = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 5000);
    const onLine = (line) => {
      const message = JSON.parse(line);
      if (message.id !== id) return;
      clearTimeout(timer);
      lines.off("line", onLine);
      resolve(message);
    };
    lines.on("line", onLine);
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return response;
}

const initialized = await request("initialize", {});
assert.equal(initialized.result.serverInfo.name, "ocr-xray");
assert.equal(initialized.result.serverInfo.version, "0.2.1");
const parseError = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Timeout waiting for parse error")), 5000);
  const onLine = (line) => {
    const message = JSON.parse(line);
    if (message.id !== null || message.error?.code !== -32700) return;
    clearTimeout(timer);
    lines.off("line", onLine);
    resolve(message);
  };
  lines.on("line", onLine);
});
child.stdin.write("{broken json}\n");
assert.equal((await parseError).error.message, "Parse error");
const listed = await request("tools/list");
const names = listed.result.tools.map((tool) => tool.name);
for (const expected of ["ocrx_read", "ocrx_scan", "ocrx_heal", "ocrx_glossary"]) assert.ok(names.includes(expected));
const toolError = await request("tools/call", {
  name: "ocrx_read",
  arguments: { path: "missing-transport-test.png" }
});
assert.equal(toolError.result.isError, true);
const toolErrorBody = JSON.parse(toolError.result.content[0].text);
assert.equal(toolErrorBody.code, "OCRX_TOOL_ERROR");
assert.equal(toolError.error, undefined);
child.stdin.end();
await new Promise((resolve) => child.on("exit", resolve));
console.log(JSON.stringify({ protocol: "ok", tools: names }));

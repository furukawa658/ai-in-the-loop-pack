import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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
const listed = await request("tools/list");
const names = listed.result.tools.map((tool) => tool.name);
for (const expected of ["ocrx_read", "ocrx_scan", "ocrx_heal", "ocrx_glossary"]) assert.ok(names.includes(expected));
child.stdin.end();
await new Promise((resolve) => child.on("exit", resolve));
console.log(JSON.stringify({ protocol: "ok", tools: names }));

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function inspect(command, args, expectedTools) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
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
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 10_000);
    pending.set(requestId, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
  });
  try {
    const initialized = await request("initialize");
    assert.equal(initialized.result.serverInfo.name, "ui-xray");
    const listed = await request("tools/list");
    assert.deepEqual(listed.result.tools.map((tool) => tool.name).sort(), expectedTools);
  } finally {
    child.kill();
    reader.close();
  }
}

await inspect(process.execPath, [path.join(root, "dist", "mcp.cjs")], ["ui_act", "ui_compare", "ui_history", "ui_scan", "ui_snapshot", "ui_windows"]);
if (process.platform === "win32") {
  await inspect(path.join(root, "bin", "win32-x64", "ui-xray.exe"), ["mcp"], ["ui_act", "ui_scan", "ui_windows"]);
}
console.log(JSON.stringify({ status: "passed", transports: process.platform === "win32" ? ["node", "native"] : ["node"] }));

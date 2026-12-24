import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Manual E2E for a11yx_probe: node test/probe-e2e.mjs "<path to Chrome or Edge>"
const browser = process.argv[2];
if (!browser || !existsSync(browser)) throw new Error("Usage: node test/probe-e2e.mjs <chrome or edge executable>");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'" });
  response.end(`<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>t</h1></main>
<script>window.axe = "page value";
const image = document.createElement("img"); image.src = "a.png";
const faint = document.createElement("p"); faint.textContent = "faint"; faint.style.color = "#ddd";
document.querySelector("main").append(image, faint);</script></body></html>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const profile = await mkdtemp(path.join(os.tmpdir(), "a11yx-browser-"));
const child = spawn(browser, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", url], { stdio: "ignore" });

function run(args) {
  return new Promise((resolve, reject) => {
    const cli = spawn(process.execPath, [path.join(root, "dist", "cli.cjs"), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    cli.stdout.on("data", (chunk) => { stdout += chunk; });
    cli.stderr.on("data", (chunk) => { stderr += chunk; });
    cli.once("error", reject);
    cli.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

try {
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt += 1) {
    port = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0];
    if (!port) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(port, "browser did not expose a CDP port");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const result = await run(["probe", "--endpoint", `http://127.0.0.1:${port}`, "--url", url]);
  assert.equal(result.code, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  const codes = report.anomalies.map((item) => item.code);
  assert.equal(report.mode, "rendered");
  assert.ok(codes.includes("A11Y-AXE-image-alt"), codes.join(", "));
  assert.ok(codes.includes("A11Y-AXE-color-contrast"), codes.join(", "));
  console.log(JSON.stringify({ status: "passed", codes }));
} finally {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}

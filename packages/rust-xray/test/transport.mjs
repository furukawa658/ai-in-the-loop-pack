import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "cli.cjs");
const mcp = path.join(root, "dist", "mcp.cjs");
const directory = await mkdtemp(path.join(tmpdir(), "rust-xray-transport-"));
try {
  const source = path.join(directory, "sample.rs");
  await writeFile(source, "pub fn load(path: &str) -> std::io::Result<String> { std::fs::read_to_string(path).unwrap() }\n", "utf8");

  const cliResult = spawnSync(process.execPath, [cli, "scan", source], { encoding: "utf8" });
  assert.equal(cliResult.status, 0, cliResult.stderr);
  const cliReport = JSON.parse(cliResult.stdout);
  assert.equal(cliReport.provider, "rust-xray");
  assert.equal(cliReport.anomalies[0].code, "RUST-001");

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "rust_scan", arguments: { path: source } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rust_heal", arguments: { path: source } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rust_heal", arguments: { path: source } } }
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";
  const mcpResult = spawnSync(process.execPath, [mcp], {
    encoding: "utf8",
    input: requests,
    env: { ...process.env, RUST_XRAY_EXTENSION_ROOT: root }
  });
  assert.equal(mcpResult.status, 0, mcpResult.stderr);
  const responses = mcpResult.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses[0].result.serverInfo.name, "rust-xray");
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "rust_scan"));
  const payload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(payload.anomalies[0].code, "RUST-001");
  const firstHeal = JSON.parse(responses[3].result.content[0].text);
  const secondHeal = JSON.parse(responses[4].result.content[0].text);
  assert.equal(firstHeal.modified, true);
  assert.equal(secondHeal.modified, false);
  assert.equal(secondHeal.actions.length, 0);
  console.log(JSON.stringify({ cli: cliReport.summary, mcpTools: responses[1].result.tools.map((tool) => tool.name), serializedHeal: [firstHeal.modified, secondHeal.modified] }, null, 2));
} finally {
  await rm(directory, { recursive: true, force: true });
}

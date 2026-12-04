import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFixtureCsv, createFixtureXlsx } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageVersion = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")).version;
const fixtureDir = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-transport-"));

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function createMcpClient() {
  const child = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], {
    stdio: ["pipe", "pipe", "inherit"]
  });
  const pending = new Map();
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  input.on("line", (line) => {
    const payload = JSON.parse(line);
    const handler = pending.get(payload.id);
    if (handler) {
      pending.delete(payload.id);
      handler(payload);
    }
  });
  let nextId = 1;
  return {
    request(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 10_000);
        pending.set(id, (payload) => {
          clearTimeout(timeout);
          resolve(payload);
        });
      });
    },
    close() {
      input.close();
      child.kill();
    }
  };
}

try {
  const xlsxPath = await createFixtureXlsx(path.join(fixtureDir, "transport.xlsx"));
  const csvPath = await createFixtureCsv(path.join(fixtureDir, "transport.csv"));
  const xlsxHash = hash(await readFile(xlsxPath));
  const csvHash = hash(await readFile(csvPath));
  const cli = async (filePath, extra = []) => JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "scan",
    filePath,
    ...extra
  ])).stdout);
  const cliXlsx = await cli(xlsxPath, ["--include-hidden"]);
  const cliCsv = await cli(csvPath);

  const client = createMcpClient();
  try {
    const initialized = await client.request("initialize", {});
    assert.equal(initialized.result.serverInfo.name, "sheet-xray");
    assert.equal(initialized.result.serverInfo.version, packageVersion);
    const listed = await client.request("tools/list", {});
    for (const name of ["sheetx_scan", "sheetx_scan_workspace", "sheetx_diff_scans"]) {
      assert.ok(listed.result.tools.some((tool) => tool.name === name));
    }
    for (const [filePath, cliResult] of [[xlsxPath, cliXlsx], [csvPath, cliCsv]]) {
      const response = await client.request("tools/call", {
        name: "sheetx_scan",
        arguments: { filePath, includeHidden: true }
      });
      const mcpResult = JSON.parse(response.result.content[0].text);
      assert.equal(mcpResult.domain, cliResult.domain);
      assert.equal(mcpResult.targetHash, cliResult.targetHash);
      assert.deepEqual(
        mcpResult.anomalies.map((anomaly) => anomaly.code).sort(),
        cliResult.anomalies.map((anomaly) => anomaly.code).sort()
      );
    }
  } finally {
    client.close();
  }

  assert.equal(hash(await readFile(xlsxPath)), xlsxHash);
  assert.equal(hash(await readFile(csvPath)), csvHash);
  console.log(JSON.stringify({ status: "passed", xlsxAnomalies: cliXlsx.anomalies.length, csvAnomalies: cliCsv.anomalies.length }));
} finally {
  await rm(fixtureDir, { recursive: true, force: true });
}

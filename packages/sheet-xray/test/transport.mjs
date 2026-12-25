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
  const cliMap = JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "map",
    xlsxPath
  ])).stdout);
  assert.equal(cliMap.domain, "sheet-xray-map");
  const cliTrace = JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "trace",
    xlsxPath,
    "Data",
    "D4",
    "--direction",
    "dependents",
    "--include-hidden"
  ])).stdout);
  assert.equal(cliTrace.domain, "sheet-xray-trace");
  assert.ok(cliTrace.nodes.some((node) => node.key === "Hidden!B1"));
  const cliImpact = JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "impact",
    xlsxPath,
    "Data",
    "D4",
    "--include-hidden"
  ])).stdout);
  assert.equal(cliImpact.domain, "sheet-xray-impact");
  assert.equal(cliImpact.summary.downstreamCellCount, 3);
  const cliPlan = JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "plan",
    xlsxPath,
    "--include-hidden"
  ])).stdout);
  assert.equal(cliPlan.domain, "sheet-xray-repair-plan");
  assert.equal(cliPlan.status, "proposed");
  const cliPatch = JSON.parse((await execFileAsync(process.execPath, [
    path.join(packageRoot, "dist", "cli.cjs"),
    "patch",
    xlsxPath,
    "--auto-fit-columns",
    "--fit-page-width",
    "--freeze-header"
  ])).stdout);
  assert.equal(cliPatch.status, "preview");

  const client = createMcpClient();
  try {
    const initialized = await client.request("initialize", {});
    assert.equal(initialized.result.serverInfo.name, "sheet-xray");
    assert.equal(initialized.result.serverInfo.version, packageVersion);
    const listed = await client.request("tools/list", {});
    for (const name of ["sheetx_scan", "sheetx_scan_workspace", "sheetx_diff_scans", "sheetx_map", "sheetx_trace", "sheetx_impact", "sheetx_plan", "sheetx_patch"]) {
      assert.ok(listed.result.tools.some((tool) => tool.name === name));
    }
    const impactResponse = await client.request("tools/call", {
      name: "sheetx_impact",
      arguments: { filePath: xlsxPath, sheet: "Data", target: "D", includeHidden: true }
    });
    const impact = JSON.parse(impactResponse.result.content[0].text);
    assert.equal(impact.domain, "sheet-xray-impact");
    assert.ok(impact.downstream.some((node) => node.key === "Hidden!B1"));
    assert.match(impact.diagram.source, /^flowchart LR/);
    const mapResponse = await client.request("tools/call", {
      name: "sheetx_map",
      arguments: { filePath: xlsxPath, includeHidden: true }
    });
    assert.equal(JSON.parse(mapResponse.result.content[0].text).domain, "sheet-xray-map");
    const traceResponse = await client.request("tools/call", {
      name: "sheetx_trace",
      arguments: { filePath: xlsxPath, sheet: "Data", address: "D4", direction: "dependents", includeHidden: true }
    });
    assert.ok(JSON.parse(traceResponse.result.content[0].text).nodes.some((node) => node.key === "Hidden!B1"));
    const planResponse = await client.request("tools/call", {
      name: "sheetx_plan",
      arguments: { filePath: xlsxPath, includeHidden: true }
    });
    assert.equal(JSON.parse(planResponse.result.content[0].text).status, "proposed");
    const patchResponse = await client.request("tools/call", {
      name: "sheetx_patch",
      arguments: { filePath: xlsxPath, autoFitColumns: true, fitPageWidth: true, freezeHeader: true }
    });
    assert.equal(JSON.parse(patchResponse.result.content[0].text).status, "preview");
    assert.equal(hash(await readFile(xlsxPath)), xlsxHash);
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
  process.stdout.write(`SHEET-X-RAY v${packageVersion} verification passed\n`);
} finally {
  await rm(fixtureDir, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { strFromU8, unzipSync } from "fflate";
import { createFixtureXlsx } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagedFiles = (await readdir(packageRoot)).filter((name) => name.endsWith(".vsix")).sort();
const vsixPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(packageRoot, packagedFiles.at(-1) ?? "");
if (!vsixPath.endsWith(".vsix")) throw new Error("No .vsix file found. Run npm run package --workspace sheet-xray first.");

const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-vsix-"));

function createMcpClient(serverPath) {
  const child = spawn(process.execPath, [serverPath], { cwd: temporary, env: { ...process.env, SHEETXRAY_WASM_PATH: "" }, stdio: ["pipe", "pipe", "pipe"] });
  const output = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let sequence = 0;
  output.on("line", (line) => {
    const message = JSON.parse(line);
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  });
  return {
    request(method, params) {
      const id = ++sequence;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        pending.set(id, resolve);
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error(`MCP request timed out: ${method}`));
        }, 10_000).unref();
      });
    },
    close() {
      output.close();
      child.kill();
    }
  };
}

try {
  const files = unzipSync(await readFile(vsixPath));
  for (const [entry, bytes] of Object.entries(files)) {
    if (!entry.startsWith("extension/")) continue;
    const destination = path.join(temporary, entry.slice("extension/".length));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  const workbook = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
  const cli = JSON.parse((await execFileAsync(process.execPath, [path.join(temporary, "dist", "cli.cjs"), "scan", workbook, "--include-hidden"], { cwd: temporary })).stdout);
  assert.equal(cli.provider, "openxml-xlsx");
  assert.equal(cli.summary.errorCount, 4);
  assert.equal(cli.summary.warningCount, 3);
  const trace = JSON.parse((await execFileAsync(process.execPath, [
    path.join(temporary, "dist", "cli.cjs"),
    "trace",
    workbook,
    "Data",
    "D4",
    "--direction",
    "dependents",
    "--include-hidden"
  ], { cwd: temporary })).stdout);
  assert.ok(trace.nodes.some((node) => node.key === "Hidden!B1"));
  const plan = JSON.parse((await execFileAsync(process.execPath, [
    path.join(temporary, "dist", "cli.cjs"),
    "plan",
    workbook,
    "--include-hidden"
  ], { cwd: temporary })).stdout);
  assert.equal(plan.status, "proposed");

  const client = createMcpClient(path.join(temporary, "dist", "mcp.cjs"));
  try {
    const initialized = await client.request("initialize", {});
    const expectedVersion = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")).version;
    assert.equal(initialized.result.serverInfo.version, expectedVersion);
    const listed = await client.request("tools/list", {});
    for (const name of ["sheetx_trace", "sheetx_impact", "sheetx_plan"]) {
      assert.ok(listed.result.tools.some((tool) => tool.name === name));
    }
    const response = await client.request("tools/call", { name: "sheetx_scan", arguments: { filePath: workbook, includeHidden: true } });
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.summary.errorCount, 4);
    assert.equal(result.summary.warningCount, 3);
    const traceResponse = await client.request("tools/call", {
      name: "sheetx_trace",
      arguments: { filePath: workbook, sheet: "Data", address: "D4", direction: "dependents", includeHidden: true }
    });
    assert.ok(JSON.parse(traceResponse.result.content[0].text).nodes.some((node) => node.key === "Hidden!B1"));
    const planResponse = await client.request("tools/call", {
      name: "sheetx_plan",
      arguments: { filePath: workbook, includeHidden: true }
    });
    assert.equal(JSON.parse(planResponse.result.content[0].text).status, "proposed");
  } finally {
    client.close();
  }

  const wasm = files["extension/dist/native/sheet-xray-native.wasm"];
  assert.equal(strFromU8(wasm).charCodeAt(0), 0);
  const packagedVersion = JSON.parse(await readFile(path.join(temporary, "package.json"), "utf8")).version;
  process.stdout.write(`${JSON.stringify({ status: "passed", vsixPath, version: packagedVersion, wasmBytes: wasm.byteLength })}\n`);
  process.stdout.write(`SHEET-X-RAY v${packagedVersion} VSIX checks passed\n`);
} finally {
  // Windows can keep the directory locked briefly after the MCP child is killed.
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

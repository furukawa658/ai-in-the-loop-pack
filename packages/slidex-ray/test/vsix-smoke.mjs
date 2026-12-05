import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { createFixturePptx } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const vsixPath = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Usage: node test/vsix-smoke.mjs <file.vsix>");
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-vsix-"));

function createMcpClient(serverPath) {
  const child = spawn(process.execPath, [serverPath], {
    cwd: temporary,
    env: { ...process.env, SLIDEXRAY_WASM_PATH: "" },
    stdio: ["pipe", "pipe", "pipe"]
  });
  const output = readline.createInterface({ input: child.stdout, terminal: false });
  const pending = new Map();
  let sequence = 0;
  output.on("line", (line) => {
    const payload = JSON.parse(line);
    const resolve = pending.get(payload.id);
    if (resolve) {
      pending.delete(payload.id);
      resolve(payload);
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
    async close() {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      output.close();
      child.stdin.end();
      child.kill();
      if (child.exitCode === null) await exited;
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

  const pptx = await createFixturePptx(path.join(temporary, "fixture.pptx"));
  const cliPath = path.join(temporary, "dist", "cli.cjs");
  const scanPath = path.join(temporary, "scan.json");
  await execFileAsync(process.execPath, [cliPath, "scan", pptx, "--json", scanPath], {
    cwd: temporary,
    env: { ...process.env, SLIDEXRAY_WASM_PATH: "" }
  });
  const scan = JSON.parse(await readFile(scanPath, "utf8"));
  assert.equal(scan.summary.errorCount + scan.summary.warningCount, 5);
  for (const code of ["TEXT_BOX_OVERFLOW_ESTIMATED", "SHAPE_OVERLAP", "SAFE_MARGIN_VIOLATION", "GROUP_CHILD_OVERFLOW"]) {
    assert.ok(scan.anomalies.some((anomaly) => anomaly.code === code), `Missing ${code}`);
  }

  const margin = scan.anomalies.find((anomaly) => anomaly.code === "SAFE_MARGIN_VIOLATION");
  assert.ok(margin);
  const patchSetPath = path.join(temporary, "patch.json");
  await writeFile(patchSetPath, JSON.stringify({
    schemaVersion: "1.0.0",
    targetPath: scan.targetPath,
    targetHash: scan.targetHash,
    patches: [{
      id: "vsix-smoke-patch",
      signature: `move_shape:${margin.unitIndex}:${margin.targetIds[0]}`,
      anomalyId: margin.id,
      op: "move_shape",
      unitIndex: margin.unitIndex,
      targetId: margin.targetIds[0],
      arguments: { x: 0.05, y: 0.79 },
      rationale: "Move the margin warning shape inside the safe area."
    }]
  }), "utf8");
  const applyOutput = JSON.parse((await execFileAsync(process.execPath, [cliPath, "heal", scanPath, patchSetPath, "--max-attempts", "1"], {
    cwd: temporary,
    env: { ...process.env, SLIDEXRAY_WASM_PATH: "" }
  })).stdout);
  assert.equal(applyOutput.status, "applied");

  const client = createMcpClient(path.join(temporary, "dist", "mcp.cjs"));
  try {
    const initialized = await client.request("initialize", {});
    const expectedVersion = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")).version;
    assert.equal(initialized.result.serverInfo.version, expectedVersion);
    const response = await client.request("tools/call", { name: "slidex_scan", arguments: { filePath: pptx } });
    const result = JSON.parse(response.result.content[0].text);
    assert.ok(result.summary.errorCount + result.summary.warningCount < scan.summary.errorCount + scan.summary.warningCount);
  } finally {
    await client.close();
  }

  const wasm = files["extension/dist/native/slidex-ray-native.wasm"];
  assert.deepEqual([...wasm.slice(0, 4)], [0, 97, 115, 109]);
  process.stdout.write(`${JSON.stringify({ status: "passed", vsixPath, wasmBytes: wasm.byteLength })}\n`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}

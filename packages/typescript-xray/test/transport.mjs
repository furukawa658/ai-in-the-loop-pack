import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Run the bundle outside the repository so that a missing bundled dependency cannot be hidden by node_modules.
const isolated = await mkdtemp(path.join(tmpdir(), "typescript-xray-transport-"));
try {
  await cp(path.join(root, "dist"), path.join(isolated, "dist"), { recursive: true });
  const workspace = path.join(isolated, "workspace");
  await mkdir(workspace);
  await writeFile(path.join(workspace, "hook.ts"), `import { useEffect } from "react";\nexport function useTick() {\n  useEffect(() => {\n    const id = setInterval(() => 1, 1000);\n  }, []);\n}\n`);

  const cli = spawnSync(process.execPath, [path.join(isolated, "dist", "cli.cjs"), "scan", workspace], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).anomalies[0].code, "TS-101");

  const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    call(3, "typescriptx_map", {}),
    call(4, "typescriptx_impact", { filePath: "hook.ts", symbol: "useTick" }),
    call(5, "typescriptx_scan", { reportPath: "base.json" }),
    call(6, "typescriptx_heal", {}),
    call(7, "typescriptx_scan", { reportPath: "after.json" }),
    call(8, "typescriptx_diff_scans", { baseReportPath: "base.json", targetReportPath: "after.json" }),
    call(9, "typescriptx_scan", { path: ".." }),
    call(10, "typescriptx_scan", { reportPath: "../outside.json" }),
    call(11, "typescriptx_heal", { dryRun: "true" }),
    call(12, "typescriptx_heal", { dry_run: true })
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";
  const mcp = spawnSync(process.execPath, [path.join(isolated, "dist", "mcp.cjs")], {
    cwd: isolated,
    encoding: "utf8",
    input: requests,
    env: { ...process.env, TYPESCRIPT_XRAY_WORKSPACE_ROOT: workspace }
  });
  assert.equal(mcp.status, 0, mcp.stderr);
  const responses = mcp.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses[0].result.serverInfo.name, "typescript-xray");
  assert.equal(responses[0].result.serverInfo.version, "0.1.1");
  assert.deepEqual(responses[1].result.tools.map((tool) => tool.name), ["typescriptx_map", "typescriptx_impact", "typescriptx_scan", "typescriptx_heal", "typescriptx_diff_scans"]);
  const content = (index) => JSON.parse(responses[index].result.content[0].text);
  assert.equal(content(2).totals.files, 1);
  assert.equal(content(3).symbol, "useTick");
  assert.equal(content(5).status, "applied");
  assert.equal(content(7).resolved.length, 1);
  assert.match(content(8).message, /TSX_BOUNDARY/);
  assert.match(content(9).message, /TSX_BOUNDARY/);
  assert.match(content(10).message, /TSX_ARGUMENT/);
  assert.match(content(11).message, /TSX_ARGUMENT/);
  const closed = spawnSync(process.execPath, [path.join(isolated, "dist", "mcp.cjs")], {
    encoding: "utf8",
    input: `${JSON.stringify(call(1, "typescriptx_scan", { path: workspace }))}\n`,
    env: { ...process.env, TYPESCRIPT_XRAY_WORKSPACE_ROOT: "" }
  });
  assert.match(closed.stdout, /TSX_BOUNDARY/);
  for (const extra of ["--dryrun", "-dry-run", "dry-run", "-n"]) {
    const typo = spawnSync(process.execPath, [path.join(isolated, "dist", "cli.cjs"), "heal", workspace, extra], { encoding: "utf8" });
    assert.equal(typo.status, 2, extra);
  }
  assert.match(await readFile(path.join(workspace, "hook.ts"), "utf8"), /clearInterval\(id\)/);
  console.log(JSON.stringify({ tools: responses[1].result.tools.length, heal: content(5).status }));
} finally {
  await rm(isolated, { recursive: true, force: true });
}

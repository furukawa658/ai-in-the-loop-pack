import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createFixtureDocx, createFixtureMarkdown } from "../dist-ts/test/fixture.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-transport-"));
function hash(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function client() {
  const child = spawn(process.execPath, [path.join(packageRoot, "dist", "mcp.cjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  const input = readline.createInterface({ input: child.stdout, terminal: false });
  input.on("line", (line) => { const payload = JSON.parse(line); pending.get(payload.id)?.(payload); pending.delete(payload.id); });
  let id = 0;
  return {
    request(method, params) {
      const requestId = ++id;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("MCP timeout")), 10_000);
        pending.set(requestId, (payload) => { clearTimeout(timer); resolve(payload); });
      });
    },
    close() { input.close(); child.kill(); }
  };
}
try {
  const markdownPath = await createFixtureMarkdown(path.join(temporary, "fixture.md"));
  const docxPath = await createFixtureDocx(path.join(temporary, "fixture.docx"));
  const mermaidPath = path.join(temporary, "mermaid.md");
  await writeFile(mermaidPath, "# Architecture\n\n```mermaid\ngraph LR\nA[Input / source] ---> B[Save]\n```\n", "utf8");
  const markdownBytes = await readFile(markdownPath);
  const docxBytes = await readFile(docxPath);
  const mermaidBytes = await readFile(mermaidPath);
  const mcp = client();
  try {
    await mcp.request("initialize", {});
    const listed = await mcp.request("tools/list", {});
    assert.ok(listed.result.tools.some((tool) => tool.name === "docx_scan"));
    assert.ok(listed.result.tools.some((tool) => tool.name === "docx_read_slice"));
    assert.ok(listed.result.tools.some((tool) => tool.name === "docx_handoff"));
    const handoffResponse = await mcp.request("tools/call", { name: "docx_handoff", arguments: { filePath: markdownPath } });
    const handoff = JSON.parse(handoffResponse.result.content[0].text);
    assert.equal(handoff.status, "READY_FOR_HUMAN");
    await assert.rejects(execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "handoff", markdownPath]), (error) => error.code === 1);
    const mcpSlice = await mcp.request("tools/call", { name: "docx_read_slice", arguments: { filePath: markdownPath, blockId: "md-l1" } });
    const remoteSlice = JSON.parse(mcpSlice.result.content[0].text);
    const cliSlice = JSON.parse((await execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "slice", markdownPath, "--block", "md-l1", "--max-blocks", "1"])).stdout);
    assert.equal(remoteSlice.blockId, "md-l1");
    assert.equal(cliSlice.blockId, remoteSlice.blockId);
    assert.match(cliSlice.text, /# Alpha/);
    assert.equal(cliSlice.blocks.length, 1);
    const inlineHashSlice = JSON.parse((await execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "slice", markdownPath, "--block=md-l1", `--expected-hash=${cliSlice.targetHash}`])).stdout);
    assert.equal(inlineHashSlice.blockId, "md-l1");
    await assert.rejects(
      execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "slice", markdownPath, "--block", "md-l1", "--expected-hash"]),
      (error) => error.code === 2 && /requires a value/.test(error.stderr)
    );
    await assert.rejects(
      execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "slice", markdownPath, "--block", "md-l1", "--expected-hsah", cliSlice.targetHash]),
      (error) => error.code === 2 && /Unknown slice argument/.test(error.stderr)
    );
    const invalidHash = await mcp.request("tools/call", { name: "docx_read_slice", arguments: { filePath: markdownPath, blockId: "md-l1", expectedTargetHash: "" } });
    assert.equal(invalidHash.result.isError, true);
    const invalidSliceType = await mcp.request("tools/call", { name: "docx_read_slice", arguments: { filePath: markdownPath, blockId: 1, resolveReferences: "false" } });
    assert.equal(invalidSliceType.result.isError, true);
    const negativeLimit = await mcp.request("tools/call", { name: "docx_scan", arguments: { filePath: docxPath, maxExpandedBytes: -1 } });
    assert.equal(negativeLimit.result.isError, true);
    const excessiveLimit = await mcp.request("tools/call", { name: "docx_scan", arguments: { filePath: docxPath, maxExpandedBytes: 2_147_483_647 } });
    assert.equal(excessiveLimit.result.isError, true);
    const fractionalFiles = await mcp.request("tools/call", { name: "docx_scan_workspace", arguments: { workspaceRoot: temporary, maxFiles: 1.5 } });
    assert.equal(fractionalFiles.result.isError, true);
    const boundedWorkspace = await mcp.request("tools/call", { name: "docx_scan_workspace", arguments: { workspaceRoot: temporary, maxFiles: 1 } });
    const workspaceResult = JSON.parse(boundedWorkspace.result.content[0].text);
    assert.equal(boundedWorkspace.result.isError, undefined, boundedWorkspace.result.content[0].text);
    assert.equal(workspaceResult.scannedCount, 1);
    assert.equal(workspaceResult.discoveryTruncated, true);
    for (const targetPath of [markdownPath, mermaidPath, docxPath]) {
      const cli = JSON.parse((await execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "scan", targetPath])).stdout);
      const response = await mcp.request("tools/call", { name: "docx_scan", arguments: { filePath: targetPath } });
      const remote = JSON.parse(response.result.content[0].text);
      assert.equal(remote.provider, cli.provider);
      assert.deepEqual(remote.anomalies.map((item) => item.code).sort(), cli.anomalies.map((item) => item.code).sort());
      if (targetPath === mermaidPath) {
        assert.ok(remote.anomalies.some((item) => item.code.startsWith("DIAG-")));
      }
    }
    const oversized = await mcp.request("tools/call", { name: "docx_scan", arguments: { filePath: markdownPath, maxBytes: 1 } });
    assert.equal(oversized.result.isError, true);
    const error = JSON.parse(oversized.result.content[0].text);
    assert.equal(error.code, "DOCX_TOOL_ERROR");
    assert.match(error.message, /size limit/);
  } finally { mcp.close(); }
  assert.equal(hash(await readFile(markdownPath)), hash(markdownBytes));
  assert.equal(hash(await readFile(mermaidPath)), hash(mermaidBytes));
  assert.equal(hash(await readFile(docxPath)), hash(docxBytes));
  console.log(JSON.stringify({ status: "passed", formats: ["markdown", "markdown+mermaid", "docx"] }));
} finally { await rm(temporary, { recursive: true, force: true }); }

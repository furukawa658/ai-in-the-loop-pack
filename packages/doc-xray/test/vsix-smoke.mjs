import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/vsix-smoke.mjs <file.vsix>");

function runNode(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr || stdout || `Exit code ${code}`)));
  });
}

function runMcp(serverPath, env, filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    let buffer = "";
    const responses = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error("MCP smoke timeout")); }, 10_000);
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) responses.push(JSON.parse(line));
        newline = buffer.indexOf("\n");
      }
      if (responses.length === 4) child.stdin.end();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr || `MCP exit code ${code}`));
      resolve(responses.sort((left, right) => left.id - right.id));
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "docx_read_slice", arguments: { filePath, blockId: "docx-p1" } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "docx_handoff", arguments: { filePath } } })}\n`);
  });
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-vsix-"));
try {
  const entries = unzipSync(await readFile(path.resolve(vsixPath)));
  for (const [name, bytes] of Object.entries(entries)) {
    const target = path.join(temporary, name.replaceAll("/", path.sep));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  const extensionRoot = path.join(temporary, "extension");
  const fixturePath = path.join(temporary, "fixture.docx");
  const fixture = {
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Packaged smoke</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`)
  };
  await writeFile(fixturePath, zipSync(fixture));

  const env = { ...process.env, DOCXRAY_WASM_PATH: path.join(extensionRoot, "dist", "native", "doc-xray-native.wasm") };
  const cli = await runNode([path.join(extensionRoot, "dist", "cli.cjs"), "scan", fixturePath], { env });
  const cliResult = JSON.parse(cli.stdout);
  assert.equal(cliResult.provider, "openxml-docx");
  assert.ok(cliResult.units[0].shapes.length > 0);
  const cliSlice = JSON.parse((await runNode([path.join(extensionRoot, "dist", "cli.cjs"), "slice", fixturePath, "--block", "docx-p1"], { env })).stdout);
  assert.equal(cliSlice.text, "Packaged smoke");
  const cliHandoff = JSON.parse((await runNode([path.join(extensionRoot, "dist", "cli.cjs"), "handoff", fixturePath], { env })).stdout);
  assert.equal(cliHandoff.status, "NO_ACTION_REQUIRED");

  const responses = await runMcp(path.join(extensionRoot, "dist", "mcp.cjs"), env, fixturePath);
  assert.equal(responses[0].result.serverInfo.version, "0.3.0");
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "docx_read_slice"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "docx_handoff"));
  const mcpSlice = JSON.parse(responses[2].result.content[0].text);
  const mcpHandoff = JSON.parse(responses[3].result.content[0].text);
  assert.equal(mcpSlice.text, cliSlice.text);
  assert.equal(mcpHandoff.status, cliHandoff.status);
  console.log(JSON.stringify({ status: "passed", provider: cliResult.provider, version: responses[0].result.serverInfo.version }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

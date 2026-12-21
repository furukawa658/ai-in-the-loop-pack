import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");
const files = unzipSync(await readFile(path.resolve(vsixPath)));
const names = Object.keys(files);
const lower = names.map((name) => name.toLowerCase());
for (const required of [
  "extension.vsixmanifest",
  "extension/package.json",
  "extension/readme.md",
  "extension/readme.ja.md",
  "extension/copilot-instructions.md",
  "extension/license.txt",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  "extension/bin/win32-x64/ocr-xray.exe",
  "extension/media/ocr-xray.png"
]) assert.ok(lower.includes(required), `Missing ${required}`);
for (const forbidden of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/native/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(forbidden)), false, `Forbidden ${forbidden}`);
}
const manifest = JSON.parse(strFromU8(files[names.find((name) => name.toLowerCase() === "extension/package.json")]));
assert.equal(manifest.name, "ocr-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ocrx_read"));
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ocrx_heal"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "ocr-xray.local"));
const icon = Buffer.from(files[names.find((name) => name.toLowerCase() === "extension/media/ocr-xray.png")]);
assert.equal(icon.toString("hex", 0, 8), "89504e470d0a1a0a");
assert.equal(icon.readUInt32BE(16), 1024);
assert.equal(icon.readUInt32BE(20), 1024);
const binary = files[names.find((name) => name.toLowerCase() === "extension/bin/win32-x64/ocr-xray.exe")];
assert.ok(binary.byteLength <= 12 * 1024 * 1024, "ocr-xray.exe exceeds 12MB");
console.log(JSON.stringify({ vsixPath, entryCount: names.length, icon: "1024x1024 PNG", nativeBytes: binary.byteLength, version: manifest.version }, null, 2));

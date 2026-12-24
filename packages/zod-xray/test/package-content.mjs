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
  "extension/changelog.md",
  "extension/license.txt",
  "extension/icon.png",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs"
]) assert.ok(lower.includes(required), `Missing ${required}`);

for (const forbidden of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(forbidden)), false, `Forbidden ${forbidden}`);
}

const manifest = JSON.parse(strFromU8(files[names.find((name) => name.toLowerCase() === "extension/package.json")]));
assert.equal(manifest.name, "zod-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, "0.1.2");
assert.ok(manifest.contributes.commands.some((command) => command.command === "zod-xray.copyMcpConfig"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "shunsukef.zod-xray-mcp"));
assert.deepEqual(manifest.contributes.languageModelTools.map((tool) => tool.name), [
  "zod_scan",
  "zod_heal",
  "zod_preview",
  "zod_fuzz",
  "zod_compile_llm_schema",
  "zod_slice"
]);

console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version }, null, 2));

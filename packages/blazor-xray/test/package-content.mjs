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
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  "extension/media/blazor-xray.png"
]) assert.ok(lower.includes(required), `Missing ${required}`);
for (const prefix of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(prefix)), false, `Forbidden ${prefix}`);
}
const iconEntry = names.find((name) => name.toLowerCase() === "extension/media/blazor-xray.png");
const icon = Buffer.from(files[iconEntry]);
assert.equal(icon.subarray(1, 4).toString("ascii"), "PNG", "Icon must be PNG");
const dimensions = { width: icon.readUInt32BE(16), height: icon.readUInt32BE(20) };
assert.deepEqual(dimensions, { width: 1024, height: 1024 });
const manifest = JSON.parse(strFromU8(files[names.find((name) => name.toLowerCase() === "extension/package.json")]));
assert.equal(manifest.name, "blazor-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.commands.some((item) => item.command === "blazorXray.repairActive"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((item) => item.id === "blazor-xray.local"));
assert.deepEqual(manifest.contributes.languageModelTools.map((item) => item.name).sort(), ["blazorx_heal", "blazorx_impact", "blazorx_map", "blazorx_scaffold", "blazorx_scan"]);
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, dimensions }, null, 2));

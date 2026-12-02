import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) {
  throw new Error("Usage: node test/package-content.mjs <file.vsix>");
}

const files = unzipSync(await readFile(path.resolve(vsixPath)));
const names = Object.keys(files);
const namesLower = names.map((name) => name.toLowerCase());
const required = [
  "extension.vsixmanifest",
  "extension/package.json",
  "extension/readme.md",
  "extension/license.txt",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  "extension/media/slidex-ray.jpg"
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected.toLowerCase()), `Missing required VSIX entry: ${expected}`);
}

const forbidden = [
  "extension/src/",
  "extension/test/",
  "extension/dist-ts/",
  "extension/.xray/",
  "extension/node_modules/"
];
for (const prefix of forbidden) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden content in VSIX: ${prefix}`);
}

const manifestText = strFromU8(files["extension/package.json"]);
const manifest = JSON.parse(manifestText);
assert.equal(manifest.name, "slidex-ray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.main, "./dist/extension.cjs");
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version }, null, 2));

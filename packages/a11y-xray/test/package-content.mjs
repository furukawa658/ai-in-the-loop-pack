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
  "extension/dist/third_party_notices.txt",
  "extension/media/a11y-xray.jpg"
]) assert.ok(lower.includes(required), `Missing ${required}`);
for (const forbidden of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(forbidden)), false, `Forbidden ${forbidden}`);
}

const entry = (name) => files[names.find((candidate) => candidate.toLowerCase() === name)];
assert.match(strFromU8(entry("extension/dist/third_party_notices.txt")), /## axe-core [\s\S]*## jsdom /);

const manifest = JSON.parse(strFromU8(entry("extension/package.json")));
assert.equal(manifest.name, "a11y-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "a11y-xray.local"));

console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version }, null, 2));

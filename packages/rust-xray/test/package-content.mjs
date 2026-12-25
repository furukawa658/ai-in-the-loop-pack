import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
const target = process.argv[3];
if (!vsixPath || !target) throw new Error("Usage: node test/package-content.mjs <file.vsix> <target>");
const executable = target.startsWith("win32-") ? "rust-xray.exe" : "rust-xray";
const binaryEntry = `extension/bin/${target}/${executable}`;

const files = unzipSync(await readFile(path.resolve(vsixPath)));
const names = Object.keys(files);
const lower = names.map((name) => name.toLowerCase());
for (const required of [
  "extension.vsixmanifest",
  "extension/package.json",
  "extension/readme.md",
  "extension/readme.ja.md",
  "extension/license.txt",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  binaryEntry,
  "extension/media/rust-xray.jpg"
]) assert.ok(lower.includes(required), `Missing ${required}`);
assert.equal(lower.filter((name) => name.startsWith("extension/bin/")).length, 1, "VSIX must contain one target binary");
const vsixManifest = strFromU8(files[names.find((name) => name.toLowerCase() === "extension.vsixmanifest")]);
assert.match(vsixManifest, new RegExp(`TargetPlatform="${target}"`));
for (const prefix of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(prefix)), false, `Forbidden ${prefix}`);
}
const iconName = names.find((name) => name.toLowerCase() === "extension/media/rust-xray.jpg");
const icon = Buffer.from(files[iconName]);
assert.equal(icon[0], 0xff, "Icon must be JPEG");
assert.equal(icon[1], 0xd8, "Icon must be JPEG");
let width = 0;
let height = 0;
let offset = 2;
while (offset < icon.length) {
  while (offset < icon.length && icon[offset] === 0xff) offset += 1;
  const marker = icon[offset++];
  if (marker === 0xd9 || marker === 0xda) break;
  if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
  const length = icon.readUInt16BE(offset);
  if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
    height = icon.readUInt16BE(offset + 3);
    width = icon.readUInt16BE(offset + 5);
    break;
  }
  offset += length;
}
assert.equal(width, height, "Icon must be square");
assert.ok(width <= 1024 && height <= 1024, `Icon exceeds 1024x1024: ${width}x${height}`);
const manifest = JSON.parse(strFromU8(files[names.find((name) => name.toLowerCase() === "extension/package.json")]));
assert.equal(manifest.name, "rust-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.commands.some((item) => item.command === "rustXray.healActive"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((item) => item.id === "rust-xray.local"));
assert.ok(manifest.contributes.languageModelTools.some((item) => item.name === "rust_scan"));
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, icon: { width, height } }, null, 2));

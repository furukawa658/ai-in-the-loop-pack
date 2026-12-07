import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");

function jpegDimensions(bytes) {
  assert.equal(bytes[0], 0xff, "Icon must be JPEG");
  assert.equal(bytes[1], 0xd8, "Icon must be JPEG");
  let offset = 2;
  while (offset < bytes.length) {
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  throw new Error("Could not read JPEG dimensions");
}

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
  "extension/bin/win32-x64/ui-xray.exe",
  "extension/media/ui-xray.jpg"
]) assert.ok(lower.includes(required), `Missing ${required}`);
for (const forbidden of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/native/", "extension/node_modules/"]) {
  assert.equal(lower.some((name) => name.startsWith(forbidden)), false, `Forbidden ${forbidden}`);
}

const iconEntry = names.find((name) => name.toLowerCase() === "extension/media/ui-xray.jpg");
const iconDimensions = jpegDimensions(Buffer.from(files[iconEntry]));
assert.equal(iconDimensions.width, 1024);
assert.equal(iconDimensions.height, 1024);
const binaryEntry = names.find((name) => name.toLowerCase() === "extension/bin/win32-x64/ui-xray.exe");
assert.ok(files[binaryEntry].byteLength <= 5 * 1024 * 1024, "ui-xray.exe exceeds 5MB");

const manifestEntry = names.find((name) => name.toLowerCase() === "extension/package.json");
const manifest = JSON.parse(strFromU8(files[manifestEntry]));
assert.equal(manifest.name, "ui-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ui_scan"));
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ui_act"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "ui-xray.local"));

console.log(JSON.stringify({ vsixPath, entryCount: names.length, iconDimensions, nativeBytes: files[binaryEntry].byteLength, version: manifest.version }, null, 2));

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");

function jpegDimensions(bytes) {
  assert.equal(bytes[0], 0xff, "Icon must be a JPEG file");
  assert.equal(bytes[1], 0xd8, "Icon must be a JPEG file");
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
const namesLower = names.map((name) => name.toLowerCase());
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
  "extension/media/docker-xray.jpg"
]) {
  assert.ok(namesLower.includes(required), `Missing ${required}`);
}
for (const prefix of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden ${prefix}`);
}
const iconEntry = names.find((name) => name.toLowerCase() === "extension/media/docker-xray.jpg");
const iconDimensions = jpegDimensions(Buffer.from(files[iconEntry]));
assert.ok(iconDimensions.width <= 1024 && iconDimensions.height <= 1024, `Icon exceeds 1024x1024: ${JSON.stringify(iconDimensions)}`);
const manifestEntry = names.find((name) => name.toLowerCase() === "extension/package.json");
const manifest = JSON.parse(strFromU8(files[manifestEntry]));
assert.equal(manifest.name, "docker-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, "0.1.0");
assert.equal(manifest.main, "./dist/extension.cjs");
for (const command of ["dockerXray.scanActive", "dockerXray.scanWorkspace", "dockerXray.copyAiReport", "dockerXray.copyMcpConfig"]) {
  assert.ok(manifest.contributes.commands.some((item) => item.command === command), `Missing ${command}`);
}
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((item) => item.id === "docker-xray.local"));
const mcpBundle = strFromU8(files[names.find((name) => name.toLowerCase() === "extension/dist/mcp.cjs")]);
for (const tool of ["dockerx_scan", "dockerx_scan_workspace", "dockerx_diff_scans", "dockerx_explain_rule"]) {
  assert.ok(mcpBundle.includes(tool), `MCP bundle is missing ${tool}`);
}
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, iconDimensions }, null, 2));

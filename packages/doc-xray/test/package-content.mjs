import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");

function jpegSize(bytes) {
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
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
const names = Object.keys(files).map((name) => name.toLowerCase());
for (const required of ["extension.vsixmanifest", "extension/package.json", "extension/readme.md", "extension/readme.ja.md", "extension/changelog.md", "extension/skill.md", "extension/roadmap.md", "extension/license.txt", "extension/dist/extension.cjs", "extension/dist/mcp.cjs", "extension/dist/cli.cjs", "extension/dist/native/doc-xray-native.wasm", "extension/media/doc-xray.jpg"]) {
  assert.ok(names.includes(required), `Missing ${required}`);
}
for (const prefix of ["extension/src/", "extension/test/", "extension/rust-core/", "extension/dist-ts/", "extension/node_modules/"]) {
  assert.equal(names.some((name) => name.startsWith(prefix)), false, `Forbidden ${prefix}`);
}
const iconDimensions = jpegSize(Buffer.from(files["extension/media/doc-xray.jpg"]));
assert.ok(iconDimensions.width <= 1024 && iconDimensions.height <= 1024);
const manifest = JSON.parse(strFromU8(files["extension/package.json"]));
assert.equal(manifest.name, "doc-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, "0.3.1");
assert.equal(manifest.main, "./dist/extension.cjs");
const wasm = files["extension/dist/native/doc-xray-native.wasm"];
assert.ok(wasm.byteLength > 0 && wasm.byteLength <= 500_000, `Unexpected WASM size: ${wasm.byteLength}`);
assert.ok(manifest.contributes.commands.some((item) => item.command === "docXray.scanActive"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((item) => item.id === "doc-xray.local"));
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, iconDimensions }, null, 2));

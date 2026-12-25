import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");
function jpegDimensions(bytes) {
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
  "extension/media/ocr-xray.jpg",
  "extension/media/ocr-xray-demo.gif",
  "extension/media/walkthrough.md"
]) assert.ok(lower.includes(required), `Missing ${required}`);
for (const forbidden of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/native/", "extension/node_modules/", "extension/.ocr-xray/"]) {
  assert.equal(lower.some((name) => name.startsWith(forbidden)), false, `Forbidden ${forbidden}`);
}
const manifest = JSON.parse(strFromU8(files[names.find((name) => name.toLowerCase() === "extension/package.json")]));
assert.equal(manifest.name, "ocr-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ocrx_read"));
assert.ok(manifest.contributes.languageModelTools.some((tool) => tool.name === "ocrx_heal"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "ocr-xray.local"));
for (const command of ["ocrXray.copyMarkdown", "ocrXray.readClipboard", "ocrXray.convertFolder"]) {
  assert.ok(manifest.contributes.commands.some((item) => item.command === command), `Missing command ${command}`);
}
assert.equal(manifest.contributes.walkthroughs[0].id, "ocrXray.gettingStarted");
const icon = Buffer.from(files[names.find((name) => name.toLowerCase() === "extension/media/ocr-xray.jpg")]);
const iconDimensions = jpegDimensions(icon);
assert.deepEqual(iconDimensions, { width: 1024, height: 1024 });
assert.ok(icon.byteLength < 1024 * 1024, "Marketplace icon exceeds 1MB");
const binary = files[names.find((name) => name.toLowerCase() === "extension/bin/win32-x64/ocr-xray.exe")];
assert.ok(binary.byteLength <= 12 * 1024 * 1024, "ocr-xray.exe exceeds 12MB");
console.log(JSON.stringify({ vsixPath, entryCount: names.length, iconDimensions, iconBytes: icon.byteLength, nativeBytes: binary.byteLength, version: manifest.version }, null, 2));

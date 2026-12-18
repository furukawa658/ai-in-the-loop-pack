import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";

const vsixPath = process.argv[2];
if (!vsixPath) {
  throw new Error("Usage: node test/package-content.mjs <file.vsix>");
}

function readJpegDimensions(bytes) {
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
const required = [
  "extension.vsixmanifest",
  "extension/package.json",
  "extension/readme.md",
  "extension/readme.ja.md",
  "extension/license.txt",
  "extension/media/agent-guard-pack.jpg"
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected), `Missing required VSIX entry: ${expected}`);
}
assert.equal(namesLower.some((name) => name.startsWith("extension/test/")), false, "Forbidden content in VSIX: extension/test/");

const iconEntry = names.find((name) => name.toLowerCase() === "extension/media/agent-guard-pack.jpg");
const iconDimensions = readJpegDimensions(Buffer.from(files[iconEntry]));
assert.ok(iconDimensions.width >= 128 && iconDimensions.width <= 1024, `Icon width out of range: ${iconDimensions.width}`);
assert.ok(iconDimensions.height >= 128 && iconDimensions.height <= 1024, `Icon height out of range: ${iconDimensions.height}`);

const manifestEntry = names.find((name) => name.toLowerCase() === "extension/package.json");
const manifest = JSON.parse(strFromU8(files[manifestEntry]));
assert.equal(manifest.name, "agent-guard-pack");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, "0.1.0");
assert.deepEqual(manifest.extensionPack, ["ShunsukeF.think-xray", "ShunsukeF.inazuma-pwsh", "ShunsukeF.shintoghi", "ShunsukeF.hyogi"]);

for (const readmeName of ["extension/readme.md", "extension/readme.ja.md"]) {
  const readmeEntry = names.find((name) => name.toLowerCase() === readmeName);
  const readme = strFromU8(files[readmeEntry]);
  for (const text of ["THINK-X-RAY", "ContextTrim", "Shintoghi", "Hyogi", "convene_ai_council"]) {
    assert.ok(readme.includes(text), `${readmeName}: missing ${text}`);
  }
}

console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, extensionPack: manifest.extensionPack, iconDimensions }, null, 2));

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vsixPath = process.argv[2];
const packName = process.argv[3];
if (!vsixPath || !packName) {
  throw new Error("Usage: node test/purpose-pack-content.mjs <file.vsix> <pack-name>");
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

const sourceManifest = JSON.parse(await readFile(path.join(repoRoot, `packages/${packName}/package.json`), "utf8"));
const files = unzipSync(await readFile(path.resolve(vsixPath)));
const names = Object.keys(files);
const namesLower = names.map((name) => name.toLowerCase());
const iconPath = `extension/${sourceManifest.icon}`.toLowerCase();
const required = [
  "extension.vsixmanifest",
  "extension/package.json",
  "extension/readme.md",
  "extension/readme.ja.md",
  "extension/license.txt",
  iconPath
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected), `Missing required VSIX entry: ${expected}`);
}

const forbidden = ["extension/test/", "extension/.github/"];
for (const prefix of forbidden) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden content in VSIX: ${prefix}`);
}

const iconEntry = names.find((name) => name.toLowerCase() === iconPath);
const iconDimensions = readJpegDimensions(Buffer.from(files[iconEntry]));
assert.ok(iconDimensions.width <= 1024, `Icon width exceeds 1024px: ${iconDimensions.width}`);
assert.ok(iconDimensions.height <= 1024, `Icon height exceeds 1024px: ${iconDimensions.height}`);

const manifestEntry = names.find((name) => name.toLowerCase() === "extension/package.json");
const manifest = JSON.parse(strFromU8(files[manifestEntry]));
assert.equal(manifest.name, packName);
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, sourceManifest.version);
assert.ok(manifest.extensionPack.length > 0, "Extension Pack must contain at least one extension");
assert.equal(new Set(manifest.extensionPack).size, manifest.extensionPack.length, "Duplicate extension IDs are not allowed");
assert.ok(manifest.extensionPack.every((id) => id.startsWith("ShunsukeF.")), "Pack members must use the expected publisher");
assert.ok(manifest.keywords.length > 0, "Marketplace keywords are required");

for (const readmeName of ["extension/readme.md", "extension/readme.ja.md"]) {
  const readmeEntry = names.find((name) => name.toLowerCase() === readmeName);
  const readme = strFromU8(files[readmeEntry]);
  assert.ok(readme.includes(`ShunsukeF.${packName}`), `${readmeName}: missing Marketplace ID`);
  for (const extensionId of manifest.extensionPack) {
    assert.ok(readme.includes(extensionId), `${readmeName}: missing ${extensionId}`);
  }
}

console.log(JSON.stringify({ vsixPath, packName, entryCount: names.length, version: manifest.version, extensionPack: manifest.extensionPack, iconDimensions }, null, 2));

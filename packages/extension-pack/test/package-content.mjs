import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const sourceManifest = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));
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
  "extension/media/ai-in-the-loop-pack.jpg"
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected), `Missing required VSIX entry: ${expected}`);
}

const forbidden = ["extension/test/"];
for (const prefix of forbidden) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden content in VSIX: ${prefix}`);
}

const iconEntry = names.find((name) => name.toLowerCase() === "extension/media/ai-in-the-loop-pack.jpg");
const iconDimensions = readJpegDimensions(Buffer.from(files[iconEntry]));
assert.ok(iconDimensions.width <= 1024, `Icon width exceeds 1024px: ${iconDimensions.width}`);
assert.ok(iconDimensions.height <= 1024, `Icon height exceeds 1024px: ${iconDimensions.height}`);

const manifestEntry = names.find((name) => name.toLowerCase() === "extension/package.json");
const manifest = JSON.parse(strFromU8(files[manifestEntry]));
assert.equal(manifest.name, "ai-in-the-loop-pack");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, sourceManifest.version);
assert.equal(manifest.extensionPack.length, 21);
assert.equal(new Set(manifest.extensionPack).size, manifest.extensionPack.length, "Duplicate extension IDs are not allowed");
assert.deepEqual(manifest.extensionPack, ["ShunsukeF.slidex-ray", "ShunsukeF.sheet-xray", "ShunsukeF.doc-xray", "ShunsukeF.pipe-xray", "ShunsukeF.diagram-xray", "ShunsukeF.pdf-xray", "ShunsukeF.ocr-xray", "ShunsukeF.mdx-xray", "ShunsukeF.playwright-xray", "ShunsukeF.java-xray", "ShunsukeF.csharp-xray-analyzer", "ShunsukeF.blazor-xray", "ShunsukeF.rust-xray", "ShunsukeF.python-xray", "ShunsukeF.typescript-xray", "ShunsukeF.openapi-xray", "ShunsukeF.ui-xray", "ShunsukeF.a11y-xray", "ShunsukeF.zod-xray", "ShunsukeF.mock-xray", "ShunsukeF.chaos-forge"]);
assert.ok(manifest.extensionPack.every((id) => id.startsWith("ShunsukeF.")), "Pack members must use the expected publisher");

for (const readmeName of ["extension/readme.md", "extension/readme.ja.md"]) {
  const readmeEntry = names.find((name) => name.toLowerCase() === readmeName);
  const readme = strFromU8(files[readmeEntry]);
  for (const productName of [
    "SLIDEX-RAY",
    "SHEET-X-RAY",
    "DOC-X-RAY",
    "PIPE-X-RAY",
    "DIAGRAM-X-RAY",
    "PDF-X-RAY",
    "OCR-X-RAY",
    "MDX-X-RAY",
    "PLAYWRIGHT-X-RAY",
    "JAVA-X-RAY",
    "CSHARP-X-RAY",
    "BLAZOR-X-RAY",
    "RUST-X-RAY",
    "PYTHON-X-RAY",
    "TYPESCRIPT-X-RAY",
    "OPENAPI-X-RAY",
    "UI-X-RAY",
    "A11Y-X-RAY",
    "ZOD-X-RAY",
    "MOCK-X-RAY",
    "ChaosForge"
  ]) {
    assert.ok(readme.includes(productName), `${readmeName}: missing ${productName}`);
  }
}

console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, extensionPack: manifest.extensionPack, iconDimensions }, null, 2));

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
  "extension/changelog.md",
  "extension/license.txt",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  "extension/dist/native/sheet-xray-native.wasm",
  "extension/media/sheet-xray.jpg",
  "extension/media/demo-problems.png",
  "extension/media/demo-mcp.png"
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected.toLowerCase()), `Missing required VSIX entry: ${expected}`);
}

const iconDimensions = readJpegDimensions(Buffer.from(files["extension/media/sheet-xray.jpg"]));
assert.ok(iconDimensions.width <= 1024, `Icon width exceeds 1024px: ${iconDimensions.width}`);
assert.ok(iconDimensions.height <= 1024, `Icon height exceeds 1024px: ${iconDimensions.height}`);
for (const prefix of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/", "extension/rust-core/"]) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden content in VSIX: ${prefix}`);
}
const wasm = files["extension/dist/native/sheet-xray-native.wasm"];
assert.ok(wasm);
assert.deepEqual([...wasm.slice(0, 4)], [0, 97, 115, 109], "Native core must be a WebAssembly module");
assert.ok(wasm.byteLength <= 500_000, `WASM core exceeds 500KB: ${wasm.byteLength}`);

const manifest = JSON.parse(strFromU8(files["extension/package.json"]));
const changelog = strFromU8(files["extension/changelog.md"]);
const sourceManifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.ok(changelog.includes(`## ${sourceManifest.version}`), `Missing ${sourceManifest.version} release notes`);
assert.match(changelog, /median scan time/);
assert.match(changelog, /peak RSS/);
assert.match(changelog, /benchmark:native/);
assert.equal(manifest.name, "sheet-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, sourceManifest.version);
assert.equal(manifest.main, "./dist/extension.cjs");
assert.ok(manifest.contributes.commands.some((command) => command.command === "sheetXray.scanActive"));
assert.ok(manifest.contributes.commands.some((command) => command.command === "sheetXray.saveAiReport"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "sheet-xray.local"));
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, iconDimensions }, null, 2));

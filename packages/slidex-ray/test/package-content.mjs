import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  "extension/slidex.config.schema.json",
  "extension/license.txt",
  "extension/templates/github-actions/slidex-ray.yml",
  "extension/dist/extension.cjs",
  "extension/dist/mcp.cjs",
  "extension/dist/cli.cjs",
  "extension/dist/native/slidex-ray-native.wasm",
  "extension/media/slidex-ray.jpg"
];
for (const expected of required) {
  assert.ok(namesLower.includes(expected.toLowerCase()), `Missing required VSIX entry: ${expected}`);
}

const iconDimensions = readJpegDimensions(Buffer.from(files["extension/media/slidex-ray.jpg"]));
assert.ok(iconDimensions.width <= 1024, `Icon width exceeds 1024px: ${iconDimensions.width}`);
assert.ok(iconDimensions.height <= 1024, `Icon height exceeds 1024px: ${iconDimensions.height}`);

const forbidden = [
  "extension/src/",
  "extension/test/",
  "extension/dist-ts/",
  "extension/.xray/",
  "extension/.slidex/",
  "extension/node_modules/",
  "extension/rust-core/"
];
for (const prefix of forbidden) {
  assert.equal(namesLower.some((name) => name.startsWith(prefix)), false, `Forbidden content in VSIX: ${prefix}`);
}

const wasm = files["extension/dist/native/slidex-ray-native.wasm"];
assert.ok(wasm);
assert.deepEqual([...wasm.slice(0, 4)], [0, 97, 115, 109], "Native core must be WebAssembly");
assert.ok(wasm.byteLength <= 500_000, `WASM core exceeds 500KB: ${wasm.byteLength}`);
const changelog = strFromU8(files["extension/changelog.md"]);
const workflowTemplate = strFromU8(files["extension/templates/github-actions/slidex-ray.yml"]);
const manifestText = strFromU8(files["extension/package.json"]);
const manifest = JSON.parse(manifestText);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const expectedVersion = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")).version;
assert.equal(manifest.name, "slidex-ray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, expectedVersion);
assert.ok(changelog.includes(`## ${expectedVersion}`));
assert.match(changelog, /median scan time/);
assert.match(changelog, /peak RSS/);
assert.match(changelog, /benchmark:native/);
assert.equal(manifest.main, "./dist/extension.cjs");
assert.ok(
  manifest.contributes.commands.some((command) => command.command === "slidexRay.previewSafeMarginRepair"),
  "Missing safe-margin preview command"
);
assert.ok(
  manifest.contributes.commands.some((command) => command.command === "slidex-ray.initConfig"),
  "Missing brand config initialization command"
);
assert.ok(
  manifest.contributes.menus?.["explorer/context"]?.some((entry) => entry.command === "slidexRay.scanActive"),
  "Missing PPTX explorer context-menu command"
);
assert.ok(
  ["github-copilot", "claude", "cursor", "cline", "presentation-linter"].every((keyword) => manifest.keywords.includes(keyword)),
  "Missing Marketplace discovery keywords"
);
assert.ok(
  manifest.contributes.jsonValidation.some((entry) => entry.fileMatch === "slidex.config.json"),
  "Missing slidex.config.json schema association"
);
assert.match(workflowTemplate, /include-hidden-files: true/, "CI reports must include hidden report directories");
assert.match(workflowTemplate, /config_changed=true/, "Config-only pull requests must rescan all decks");
assert.match(workflowTemplate, /--diff-filter=ACMRD/, "Deleting a config must also rescan all decks");
assert.doesNotMatch(workflowTemplate, /config_args/, "Per-deck config auto-discovery must not be overridden by a root config");
assert.match(workflowTemplate, /failed-scans\.txt/, "CI must distinguish scan execution failures");
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, iconDimensions }, null, 2));

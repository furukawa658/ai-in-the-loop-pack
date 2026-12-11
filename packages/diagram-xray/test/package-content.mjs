import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
const vsixPath = process.argv[2];
if (!vsixPath) throw new Error("Usage: node test/package-content.mjs <file.vsix>");
const files = unzipSync(await readFile(path.resolve(vsixPath)));
const names = Object.keys(files).map((name) => name.toLowerCase());
for (const required of ["extension.vsixmanifest", "extension/package.json", "extension/readme.md", "extension/readme.ja.md", "extension/license.txt", "extension/dist/extension.cjs", "extension/dist/mcp.cjs", "extension/dist/cli.cjs", "extension/media/diagram-xray.jpg", "extension/skills/diagram-compose-loop/skill.md"]) assert.ok(names.includes(required), `Missing ${required}`);
for (const prefix of ["extension/src/", "extension/test/", "extension/dist-ts/", "extension/node_modules/"]) assert.equal(names.some((name) => name.startsWith(prefix)), false, `Forbidden ${prefix}`);
const icon = files["extension/media/diagram-xray.jpg"];
let iconWidth;
let iconHeight;
const readUInt16BE = (offset) => icon[offset] * 256 + icon[offset + 1];
for (let offset = 2; offset < icon.length - 9;) {
  while (offset < icon.length && icon[offset] !== 0xff) offset += 1;
  const marker = icon[offset + 1];
  if (marker === 0xc0 || marker === 0xc2) {
    iconHeight = readUInt16BE(offset + 5);
    iconWidth = readUInt16BE(offset + 7);
    break;
  }
  const length = readUInt16BE(offset + 2);
  offset += length + 2;
}
assert.ok(iconWidth <= 1024 && iconHeight <= 1024, `Icon exceeds 1024x1024: ${iconWidth}x${iconHeight}`);
const manifest = JSON.parse(strFromU8(files["extension/package.json"]));
const sourceManifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const readme = strFromU8(files["extension/readme.md"]);
const changelog = strFromU8(files["extension/changelog.md"]);
assert.equal(manifest.name, "diagram-xray");
assert.equal(manifest.publisher, "ShunsukeF");
assert.equal(manifest.version, sourceManifest.version);
assert.match(manifest.description, /compiler/);
assert.ok(manifest.keywords.includes("drawio"));
assert.ok(manifest.keywords.includes("architecture"));
assert.match(readme, /diagramx_compose/);
assert.match(readme, /draw\.io/);
assert.ok(changelog.includes(`## ${sourceManifest.version}`));
assert.ok(manifest.contributes.commands.some((item) => item.command === "diagramXray.repairActive"));
assert.ok(manifest.contributes.chatSkills.some((item) => item.path === "./skills/diagram-compose-loop/SKILL.md"));
assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((item) => item.id === "diagram-xray.local"));
console.log(JSON.stringify({ vsixPath, entryCount: names.length, version: manifest.version, iconDimensions: { width: iconWidth, height: iconHeight } }, null, 2));

import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const allowedCategories = new Set([
  "Programming Languages", "Snippets", "Linters", "Themes", "Debuggers", "Formatters", "Keymaps", "SCM Providers",
  "Other", "Extension Packs", "Language Packs", "Data Science", "Machine Learning", "Visualization", "Notebooks", "Education", "Testing"
]);
const expected = {
  "xray-office-pack": ["ShunsukeF.slidex-ray", "ShunsukeF.sheet-xray", "ShunsukeF.doc-xray", "ShunsukeF.pdf-xray", "ShunsukeF.ocr-xray"],
  "xray-docs-pack": ["ShunsukeF.doc-xray", "ShunsukeF.mdx-xray", "ShunsukeF.diagram-xray"],
  "xray-dotnet-pack": ["ShunsukeF.csharp-xray-analyzer", "ShunsukeF.blazor-xray"],
  "xray-web-api-pack": ["ShunsukeF.typescript-xray", "ShunsukeF.a11y-xray", "ShunsukeF.openapi-xray", "ShunsukeF.zod-xray", "ShunsukeF.playwright-xray", "ShunsukeF.mock-xray", "ShunsukeF.ui-xray"],
  "xray-ci-resilience-pack": ["ShunsukeF.pipe-xray", "ShunsukeF.mock-xray", "ShunsukeF.chaos-forge"]
};
const expectedVersions = {
  "xray-office-pack": "0.1.1",
  "xray-docs-pack": "0.1.1",
  "xray-dotnet-pack": "0.1.1",
  "xray-web-api-pack": "0.2.1",
  "xray-ci-resilience-pack": "0.1.1"
};

for (const [packName, memberIds] of Object.entries(expected)) {
  const packRoot = path.join(repoRoot, "packages", packName);
  const manifest = JSON.parse(await readFile(path.join(packRoot, "package.json"), "utf8"));
  assert.equal(manifest.name, packName);
  assert.equal(manifest.publisher, "ShunsukeF");
  assert.equal(manifest.version, expectedVersions[packName]);
  assert.deepEqual(manifest.extensionPack, memberIds);
  assert.equal(new Set(manifest.extensionPack).size, manifest.extensionPack.length);
  assert.ok(manifest.keywords.length > 0 && manifest.keywords.length <= 30, `${packName}: keywords must stay within 30`);
  assert.ok(manifest.categories.includes("Extension Packs"), `${packName}: Extension Packs category is required`);
  assert.ok(manifest.categories.every((category) => allowedCategories.has(category)), `${packName}: invalid Marketplace category`);
  assert.ok(manifest.extensionPack.every((id) => !id.includes("-pack")), `${packName}: nested purpose packs are not allowed`);

  for (const file of ["README.md", "README.ja.md", "LICENSE", manifest.icon]) {
    const info = await stat(path.join(packRoot, file));
    assert.ok(info.size > 0, `${packName}: ${file} is empty`);
  }

  const english = await readFile(path.join(packRoot, "README.md"), "utf8");
  const japanese = await readFile(path.join(packRoot, "README.ja.md"), "utf8");
  for (const readme of [english, japanese]) {
    assert.ok(readme.includes(`ShunsukeF.${packName}`), `${packName}: missing Marketplace ID`);
    for (const memberId of memberIds) {
      assert.ok(readme.includes(memberId), `${packName}: missing ${memberId}`);
    }
  }
}

const completeManifest = JSON.parse(await readFile(path.join(repoRoot, "packages/extension-pack/package.json"), "utf8"));
assert.equal(completeManifest.version, "0.19.1");
assert.equal(completeManifest.extensionPack.length, 21);
assert.ok(completeManifest.keywords.length <= 30, "Complete pack keywords exceed Marketplace limit");
assert.ok(completeManifest.categories.includes("Extension Packs"));
assert.ok(completeManifest.extensionPack.every((id) => !Object.keys(expected).some((name) => id.endsWith(name))), "Complete pack must include leaf extensions directly");

console.log(`Verified ${Object.keys(expected).length} purpose packs and the 21-member complete pack.`);

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const products = [
  { directory: "slidex-ray", id: "ShunsukeF.slidex-ray", mcp: "slidex-ray.local", version: "0.4.1" },
  { directory: "sheet-xray", id: "ShunsukeF.sheet-xray", mcp: "sheet-xray.local", version: "0.2.1" },
  { directory: "doc-xray", id: "ShunsukeF.doc-xray", mcp: "doc-xray.local", version: "0.2.2" },
  { directory: "pipe-xray", id: "ShunsukeF.pipe-xray", mcp: "pipe-xray.local", version: "0.2.3" },
  { directory: "diagram-xray", id: "ShunsukeF.diagram-xray", mcp: "diagram-xray.local", version: "0.1.4" },
  { directory: "pdf-xray", id: "ShunsukeF.pdf-xray", mcp: "pdf-xray.local", version: "0.1.3" },
  { directory: "mdx-xray", id: "ShunsukeF.mdx-xray", mcp: "mdx-xray.local", version: "0.1.1" },
  { directory: "playwright-xray", id: "ShunsukeF.playwright-xray", mcp: "playwright-xray.local", version: "0.1.1" },
  { directory: "java-xray", id: "ShunsukeF.java-xray", mcp: "java-xray.local", version: "0.1.0" },
  { directory: "csharp-xray", id: "ShunsukeF.csharp-xray-analyzer", mcp: "csharp-xray.local", version: "0.1.0" },
  { directory: "rust-xray", id: "ShunsukeF.rust-xray", mcp: "rust-xray.local", version: "0.1.0" }
];

async function sourceFiles(directory) {
  const output = [];
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && /\.(?:ts|js|mjs)$/.test(entry.name)) {
        output.push(fullPath);
      }
    }
  }
  await visit(directory);
  return output;
}

for (const product of products) {
  const packageRoot = path.join(root, "packages", product.directory);
  const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
  assert.equal(manifest.publisher, "ShunsukeF", `${product.directory}: publisher`);
  assert.equal(manifest.version, product.version, `${product.directory}: version`);
  assert.equal(manifest.main, "./dist/extension.cjs", `${product.directory}: extension entry`);
  assert.equal(manifest.extensionKind?.[0], "workspace", `${product.directory}: extension kind`);
  assert.equal(manifest.capabilities?.untrustedWorkspaces?.supported, false, `${product.directory}: untrusted workspace boundary`);
  assert.ok(manifest.repository?.url?.endsWith("furukawa658/ai-in-the-loop-pack.git"), `${product.directory}: repository URL`);
  assert.ok(manifest.scripts?.build && manifest.scripts?.check && manifest.scripts?.test && manifest.scripts?.package, `${product.directory}: build/check/test/package scripts`);
  assert.ok(manifest.contributes?.commands?.length >= 4, `${product.directory}: commands`);
  assert.ok(manifest.contributes?.mcpServerDefinitionProviders?.some((provider) => provider.id === product.mcp), `${product.directory}: MCP provider`);
  assert.ok(existsSync(path.join(packageRoot, "test", "package-content.mjs")), `${product.directory}: package-content test`);
  assert.ok(existsSync(path.join(packageRoot, "LICENSE")) || existsSync(path.join(packageRoot, "LICENSE.txt")), `${product.directory}: LICENSE`);
  assert.ok(existsSync(path.join(packageRoot, "README.ja.md")), `${product.directory}: Japanese README`);

  const sourceRoot = path.join(packageRoot, "src");
  const files = await sourceFiles(sourceRoot);
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const relative = path.relative(root, file);
    assert.doesNotMatch(source, /\bfetch\s*\(/, `${relative}: network fetch is forbidden`);
    assert.doesNotMatch(source, /\b(?:axios|WebSocket|XMLHttpRequest)\b/, `${relative}: network clients are forbidden`);
    if (!(product.directory === "rust-xray" && relative.replaceAll("\\", "/").endsWith("/src/adapter.ts"))) {
      assert.doesNotMatch(source, /from\s+["']node:child_process["']/, `${relative}: child process execution is forbidden`);
    }
    assert.doesNotMatch(source, /https?:\/\//, `${relative}: hard-coded URL is forbidden in runtime source`);
    assert.doesNotMatch(source, /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[:=]\s*["'][^"']+["']/i, `${relative}: embedded credential is forbidden`);
  }

  for (const secretName of [".env", ".env.local", "secrets.json"]) {
    assert.equal(existsSync(path.join(packageRoot, secretName)), false, `${product.directory}: ${secretName} is forbidden`);
  }

  const mcpSource = await readFile(path.join(sourceRoot, "mcp.ts"), "utf8");
  assert.match(mcpSource, new RegExp(`version: \\"${product.version.replaceAll(".", "\\.")}\\"`), `${product.directory}: MCP version`);
  const scannerSource = await readFile(path.join(sourceRoot, "scanner.ts"), "utf8");
  assert.match(scannerSource, /schemaVersion:\s*"1\.0\.0"/, `${product.directory}: ScanResult schema version`);
}

const uiRoot = path.join(root, "packages", "ui-xray");
const uiManifest = JSON.parse(await readFile(path.join(uiRoot, "package.json"), "utf8"));
assert.equal(uiManifest.version, "0.1.0", "ui-xray: version");
assert.equal(uiManifest.publisher, "ShunsukeF", "ui-xray: publisher");
assert.equal(uiManifest.extensionKind?.[0], "workspace", "ui-xray: extension kind");
assert.equal(uiManifest.capabilities?.untrustedWorkspaces?.supported, false, "ui-xray: untrusted workspace boundary");
assert.ok(uiManifest.contributes?.languageModelTools?.some((tool) => tool.name === "ui_scan"), "ui-xray: ui_scan tool");
assert.ok(uiManifest.contributes?.languageModelTools?.some((tool) => tool.name === "ui_act"), "ui-xray: ui_act tool");
assert.ok(uiManifest.contributes?.mcpServerDefinitionProviders?.some((provider) => provider.id === "ui-xray.local"), "ui-xray: MCP provider");
assert.ok(existsSync(path.join(uiRoot, "bin", "win32-x64", "ui-xray.exe")), "ui-xray: Windows binary");
assert.ok(existsSync(path.join(uiRoot, "test", "transport.mjs")), "ui-xray: transport test");

const lifecycleSource = await readFile(path.join(root, "packages", "xray-core", "src", "lifecycle.ts"), "utf8");
const slidePatchSource = await readFile(path.join(root, "packages", "slidex-ray", "src", "patch.ts"), "utf8");
assert.match(lifecycleSource, /runPatchLifecycle/, "shared patch lifecycle export");
assert.match(slidePatchSource, /runPatchLifecycle/, "SLIDEX-RAY shared lifecycle integration");

const packRoot = path.join(root, "packages", "extension-pack");
const pack = JSON.parse(await readFile(path.join(packRoot, "package.json"), "utf8"));
assert.equal(pack.version, "0.9.0", "Pack version");
assert.deepEqual(pack.extensionPack, [...products.map((product) => product.id), "ShunsukeF.ui-xray"], "Pack install graph");
assert.equal(new Set(pack.extensionPack).size, pack.extensionPack.length, "Pack member duplicates");
assert.ok(existsSync(path.join(packRoot, "test", "package-content.mjs")), "Pack package-content test");

console.log(JSON.stringify({
  status: "passed",
  products: [...products.map(({ directory, version }) => ({ directory, version })), { directory: "ui-xray", version: uiManifest.version }],
  packVersion: pack.version,
  packMembers: pack.extensionPack
}, null, 2));

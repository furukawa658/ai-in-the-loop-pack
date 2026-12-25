import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const products = [
  { directory: "slidex-ray", id: "ShunsukeF.slidex-ray", mcp: "slidex-ray.local" },
  { directory: "sheet-xray", id: "ShunsukeF.sheet-xray", mcp: "sheet-xray.local" },
  { directory: "doc-xray", id: "ShunsukeF.doc-xray", mcp: "doc-xray.local" },
  { directory: "pipe-xray", id: "ShunsukeF.pipe-xray", mcp: "pipe-xray.local" },
  { directory: "diagram-xray", id: "ShunsukeF.diagram-xray", mcp: "diagram-xray.local" },
  { directory: "pdf-xray", id: "ShunsukeF.pdf-xray", mcp: "pdf-xray.local" },
  { directory: "ocr-xray", id: "ShunsukeF.ocr-xray", mcp: "ocr-xray.local" },
  { directory: "mdx-xray", id: "ShunsukeF.mdx-xray", mcp: "mdx-xray.local" },
  { directory: "playwright-xray", id: "ShunsukeF.playwright-xray", mcp: "playwright-xray.local" },
  { directory: "java-xray", id: "ShunsukeF.java-xray", mcp: "java-xray.local" },
  { directory: "csharp-xray", id: "ShunsukeF.csharp-xray-analyzer", mcp: "csharp-xray.local" },
  { directory: "blazor-xray", id: "ShunsukeF.blazor-xray", mcp: "blazor-xray.local" },
  { directory: "rust-xray", id: "ShunsukeF.rust-xray", mcp: "rust-xray.local" },
  { directory: "python-xray", id: "ShunsukeF.python-xray", mcp: "python-xray.local" },
  { directory: "openapi-xray", id: "ShunsukeF.openapi-xray", mcp: "openapi-xray.local" },
  { directory: "zod-xray", id: "ShunsukeF.zod-xray", mcp: "shunsukef.zod-xray-mcp" },
  { directory: "docker-xray", id: "ShunsukeF.docker-xray", mcp: "docker-xray.local", standalone: true }
];

const productVersions = new Map();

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
  productVersions.set(product.directory, manifest.version);
  assert.equal(manifest.publisher, "ShunsukeF", `${product.directory}: publisher`);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, `${product.directory}: version`);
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
    if (!(product.directory === "openapi-xray" && relative.replaceAll("\\", "/").endsWith("/src/runtime.ts"))) {
      assert.doesNotMatch(source, /\bfetch\s*\(/, `${relative}: network fetch is forbidden`);
    }
    assert.doesNotMatch(source, /\b(?:axios|WebSocket|XMLHttpRequest)\b/, `${relative}: network clients are forbidden`);
    const normalizedRelative = relative.replaceAll("\\", "/");
    const allowedNativeBridges = new Set([
      "packages/rust-xray/src/adapter.ts",
      "packages/ocr-xray/src/runner.ts",
      "packages/csharp-xray/src/change.ts",
      "packages/csharp-xray/src/repair.ts",
      "packages/csharp-xray/src/roslyn.ts"
    ]);
    if (!allowedNativeBridges.has(normalizedRelative)) {
      assert.doesNotMatch(source, /from\s+["']node:child_process["']/, `${relative}: child process execution is forbidden`);
    }
    let sourceWithoutMetadataUrls = source;
    if (normalizedRelative === "packages/csharp-xray/src/sarif.ts") {
      const sarifUrls = [
        "https://json.schemastore.org/sarif-2.1.0.json",
        "https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer"
      ];
      for (const url of sarifUrls) assert.match(source, new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${relative}: expected SARIF metadata URL is missing`);
      sourceWithoutMetadataUrls = sarifUrls.reduce((value, url) => value.replaceAll(url, ""), source);
    }
    // The SVG namespace is an identifier that standalone .svg files require, not a network endpoint.
    if (normalizedRelative === "packages/slidex-ray/src/preview.ts") {
      sourceWithoutMetadataUrls = source.replaceAll("http://www.w3.org/2000/svg", "");
    }
    assert.doesNotMatch(sourceWithoutMetadataUrls, /https?:\/\//, `${relative}: hard-coded URL is forbidden in runtime source`);
    assert.doesNotMatch(source, /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[:=]\s*["'][^"']+["']/i, `${relative}: embedded credential is forbidden`);
  }

  for (const secretName of [".env", ".env.local", "secrets.json"]) {
    assert.equal(existsSync(path.join(packageRoot, secretName)), false, `${product.directory}: ${secretName} is forbidden`);
  }

  if (product.directory === "openapi-xray") {
    const runtimeSource = await readFile(path.join(sourceRoot, "runtime.ts"), "utf8");
    assert.match(runtimeSource, /\["localhost", "127\.0\.0\.1", "::1"\]/, "openapi-xray: localhost-only probe boundary");
    assert.match(runtimeSource, /redirect: "error"/, "openapi-xray: probe redirects are forbidden");
    assert.match(runtimeSource, /AbortSignal\.timeout/, "openapi-xray: probe timeout is required");
  }
  const mcpFile = product.directory === "zod-xray" ? "mcp-server.ts" : "mcp.ts";
  const mcpSource = await readFile(path.join(sourceRoot, mcpFile), "utf8");
  assert.match(mcpSource, new RegExp(`version: \"${manifest.version.replaceAll(".", "\\.")}\"`), `${product.directory}: MCP version`);
  if (product.directory !== "zod-xray") {
    const scannerSource = await readFile(path.join(sourceRoot, "scanner.ts"), "utf8");
    assert.match(scannerSource, /schemaVersion:\s*"1\.0\.0"/, `${product.directory}: ScanResult schema version`);
  }
}

const uiRoot = path.join(root, "packages", "ui-xray");
const uiManifest = JSON.parse(await readFile(path.join(uiRoot, "package.json"), "utf8"));
assert.match(uiManifest.version, /^\d+\.\d+\.\d+$/, "ui-xray: version");
assert.equal(uiManifest.publisher, "ShunsukeF", "ui-xray: publisher");
assert.equal(uiManifest.extensionKind?.[0], "workspace", "ui-xray: extension kind");
assert.equal(uiManifest.capabilities?.untrustedWorkspaces?.supported, false, "ui-xray: untrusted workspace boundary");
assert.ok(uiManifest.contributes?.languageModelTools?.some((tool) => tool.name === "ui_scan"), "ui-xray: ui_scan tool");
assert.ok(uiManifest.contributes?.languageModelTools?.some((tool) => tool.name === "ui_act"), "ui-xray: ui_act tool");
assert.ok(uiManifest.contributes?.mcpServerDefinitionProviders?.some((provider) => provider.id === "ui-xray.local"), "ui-xray: MCP provider");
assert.ok(existsSync(path.join(uiRoot, "bin", "win32-x64", "ui-xray.exe")), "ui-xray: Windows binary");
assert.ok(existsSync(path.join(uiRoot, "test", "transport.mjs")), "ui-xray: transport test");

const a11yRoot = path.join(root, "packages", "a11y-xray");
const a11yManifest = JSON.parse(await readFile(path.join(a11yRoot, "package.json"), "utf8"));
assert.match(a11yManifest.version, /^\d+\.\d+\.\d+$/, "a11y-xray: version");
assert.equal(a11yManifest.publisher, "ShunsukeF", "a11y-xray: publisher");
assert.equal(a11yManifest.extensionKind?.[0], "workspace", "a11y-xray: extension kind");
assert.equal(a11yManifest.capabilities?.untrustedWorkspaces?.supported, false, "a11y-xray: untrusted workspace boundary");
assert.ok(a11yManifest.contributes?.mcpServerDefinitionProviders?.some((provider) => provider.id === "a11y-xray.local"), "a11y-xray: MCP provider");
for (const file of await sourceFiles(path.join(a11yRoot, "src"))) {
  const source = await readFile(file, "utf8");
  const relative = path.relative(root, file);
  assert.doesNotMatch(source, /from\s+["']node:child_process["']/, `${relative}: child process execution is forbidden`);
  if (path.basename(file) !== "cdp.ts") {
    assert.doesNotMatch(source, /\b(?:fetch\s*\(|new WebSocket|axios|XMLHttpRequest)/, `${relative}: network clients are forbidden`);
  }
}
const a11yCdp = await readFile(path.join(a11yRoot, "src", "cdp.ts"), "utf8");
assert.match(a11yCdp, /\["localhost", "127\.0\.0\.1", "\[::1\]"\]/, "a11y-xray: loopback-only CDP boundary");
assert.match(a11yCdp, /redirect: "error"/, "a11y-xray: CDP redirects are forbidden");
assert.match(await readFile(path.join(a11yRoot, "src", "mcp.ts"), "utf8"), new RegExp(`version: "${a11yManifest.version.replaceAll(".", "\\.")}"`), "a11y-xray: MCP version");

const typescriptRoot = path.join(root, "packages", "typescript-xray");
const typescriptManifest = JSON.parse(await readFile(path.join(typescriptRoot, "package.json"), "utf8"));
assert.equal(typescriptManifest.publisher, "ShunsukeF", "typescript-xray: publisher");
assert.equal(typescriptManifest.extensionKind?.[0], "workspace", "typescript-xray: extension kind");
assert.equal(typescriptManifest.capabilities?.untrustedWorkspaces?.supported, false, "typescript-xray: untrusted workspace boundary");
assert.ok(typescriptManifest.contributes?.mcpServerDefinitionProviders?.some((provider) => provider.id === "typescript-xray.local"), "typescript-xray: MCP provider");
for (const file of await sourceFiles(path.join(typescriptRoot, "src"))) {
  const source = await readFile(file, "utf8");
  const relative = path.relative(root, file);
  assert.doesNotMatch(source, /from\s+["']node:(?:child_process|https?|net|vm)["']/, `${relative}: process, network, and code execution modules are forbidden`);
  assert.doesNotMatch(source, /\b(?:fetch\s*\(|new WebSocket|axios|XMLHttpRequest)|https?:\/\//, `${relative}: network access is forbidden`);
}
const typescriptMcp = await readFile(path.join(typescriptRoot, "src", "mcp.ts"), "utf8");
assert.match(typescriptMcp, new RegExp(`version: "${typescriptManifest.version.replaceAll(".", "\\.")}"`), "typescript-xray: MCP version");
assert.match(typescriptMcp, /TSX_BOUNDARY/, "typescript-xray: workspace boundary");

const dockerRoot = path.join(root, "packages", "docker-xray", "src");
assert.match(await readFile(path.join(dockerRoot, "scanner.ts"), "utf8"), /DOCKERX_BOUNDARY/, "docker-xray: workspace boundary");
assert.match(await readFile(path.join(dockerRoot, "mcp.ts"), "utf8"), /assertInsideRoots\(configured, requested/, "docker-xray: workspaceRoot cannot widen the boundary");
for (const file of await sourceFiles(dockerRoot)) {
  // cli.ts writes only the report named by --json.
  if (path.basename(file) === "cli.ts") continue;
  assert.doesNotMatch(await readFile(file, "utf8"), /\b(?:writeFile|appendFile|rename|unlink|rm|rmdir|copyFile)\s*\(/, `${path.relative(root, file)}: docker-xray must stay read-only`);
}

const lifecycleSource = await readFile(path.join(root, "packages", "xray-core", "src", "lifecycle.ts"), "utf8");
const slidePatchSource = await readFile(path.join(root, "packages", "slidex-ray", "src", "patch.ts"), "utf8");
assert.match(lifecycleSource, /runPatchLifecycle/, "shared patch lifecycle export");
assert.match(slidePatchSource, /runPatchLifecycle/, "SLIDEX-RAY shared lifecycle integration");

const packRoot = path.join(root, "packages", "extension-pack");
const pack = JSON.parse(await readFile(path.join(packRoot, "package.json"), "utf8"));
assert.equal(pack.version, "0.19.1", "Pack version");
assert.deepEqual(pack.extensionPack, [
  ...products.filter((product) => !product.standalone && !["openapi-xray", "zod-xray"].includes(product.directory)).map((product) => product.id),
  "ShunsukeF.typescript-xray",
  "ShunsukeF.openapi-xray",
  "ShunsukeF.ui-xray",
  "ShunsukeF.a11y-xray",
  "ShunsukeF.zod-xray",
  "ShunsukeF.mock-xray",
  "ShunsukeF.chaos-forge"
], "Pack install graph");
assert.equal(new Set(pack.extensionPack).size, pack.extensionPack.length, "Pack member duplicates");
assert.ok(existsSync(path.join(packRoot, "test", "package-content.mjs")), "Pack package-content test");

console.log(JSON.stringify({
  status: "passed",
  products: [...products.map(({ directory }) => ({ directory, version: productVersions.get(directory) })), { directory: "ui-xray", version: uiManifest.version }, { directory: "a11y-xray", version: a11yManifest.version }, { directory: "typescript-xray", version: typescriptManifest.version }],
  packVersion: pack.version,
  packMembers: pack.extensionPack
}, null, 2));

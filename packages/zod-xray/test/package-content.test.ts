import { describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(dirname(root));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const pack = JSON.parse(readFileSync(join(repoRoot, "packages", "extension-pack", "package.json"), "utf8"));
const extensionSource = readFileSync(join(root, "src", "extension.ts"), "utf8");
const serverSource = readFileSync(join(root, "src", "mcp-server.ts"), "utf8");
const rootPackage = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const publish = readFileSync(join(repoRoot, ".github", "workflows", "publish-zod-xray.yml"), "utf8");

describe("ZOD-X-RAY package contract", () => {
  test("Marketplace metadata and requested metal icon are publishable", () => {
    expect(manifest.name).toBe("zod-xray");
    expect(manifest.publisher).toBe("ShunsukeF");
    expect(manifest.icon).toBe("icon.png");
    expect(existsSync(join(root, "icon.png"))).toBe(true);
    expect(manifest.categories).toEqual(expect.arrayContaining(["Linters", "AI"]));
    expect(manifest.keywords).toEqual(expect.arrayContaining(["zod", "typescript", "mcp", "structured-outputs", "self-healing"]));
  });

  test("VS Code, Language Model, MCP, pack, build, and publish wiring are complete", () => {
    const toolNames = manifest.contributes.languageModelTools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(["zod_scan", "zod_heal", "zod_preview", "zod_fuzz", "zod_compile_llm_schema", "zod_slice"]);
    expect(manifest.contributes.mcpServerDefinitionProviders[0].id).toBe("shunsukef.zod-xray-mcp");
    expect(extensionSource).toContain('registerMcpServerDefinitionProvider("shunsukef.zod-xray-mcp"');
    expect(serverSource).toContain('server.registerTool("zod_scan"');
    expect(serverSource).toContain('server.registerTool("zod_compile_llm_schema"');
    expect(pack.extensionPack).toContain("ShunsukeF.zod-xray");
    expect(rootPackage.scripts.build).toContain("build --workspace zod-xray");
    expect(publish).toContain("tags: ['zod-v*']");
    expect(publish).toContain("Publish to Marketplace");
  });

  test("README describes the implemented rules and tool names without unsupported core claims", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("ZOD-001");
    expect(readme).toContain("ZOD-011");
    expect(readme).toContain("zod_compile_llm_schema");
    expect(readme).not.toContain("@xray/core");
  });
});

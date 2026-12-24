import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), "zod-xray-mcp-"));
const outsideRoot = mkdtempSync(join(tmpdir(), "zod-xray-outside-"));
let client: Client;

beforeAll(async () => {
  writeFileSync(join(root, "schema.ts"), `import { z } from "zod";\nexport const SearchToolInputSchema = z.object({ term: z.string().min(1), limit: z.number().int().optional() });`);
  writeFileSync(join(outsideRoot, "outside.ts"), `import { z } from "zod";\nexport const OutsideSchema = z.object({ secret: z.string() });`);
  symlinkSync(outsideRoot, join(root, "outside-link"), "junction");
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(packageRoot, "dist", "mcp.cjs"), "--workspace", root] });
  client = new Client({ name: "zod-xray-test", version: "1" });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
});

describe("ZOD-X-RAY MCP", () => {
  test("six AI tools are registered", async () => {
    const result = await client.listTools();
    expect(result.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["zod_scan", "zod_heal", "zod_preview", "zod_fuzz", "zod_compile_llm_schema", "zod_slice"]));
  });

  test("strict LLM compilation marks all fields required and unknown keys rejected", async () => {
    const result = await client.callTool({ name: "zod_compile_llm_schema", arguments: { filePath: "schema.ts", schemaName: "SearchToolInputSchema", provider: "openai" } });
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.schema.required).toEqual(["term", "limit"]);
    expect(payload.schema.additionalProperties).toBe(false);
  });

  test("workspace escape is rejected", async () => {
    const result = await client.callTool({ name: "zod_scan", arguments: { filePath: "../outside.ts" } });
    expect(result.isError).toBe(true);
  });

  test("workspace junction escape is rejected", async () => {
    const result = await client.callTool({ name: "zod_scan", arguments: { filePath: "outside-link/outside.ts" } });
    expect(result.isError).toBe(true);
  });
});

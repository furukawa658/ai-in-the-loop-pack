import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { scanZodSource } from "./analyzer";
import { applyZodFixes, compileZodForLlmProvider, fuzzZodSchemas, previewZodAsJsonSchema, sliceZodSchema } from "./tools";

function argumentValue(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value || fallback;
}

const workspaceRoot = resolve(argumentValue("--workspace", process.cwd()));
const workspaceRealPath = realpathSync(workspaceRoot);
const server = new McpServer({ name: "zod-xray-mcp", version: "0.1.2" });
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && path !== ".." && !isAbsolute(path));
}

function sourcePath(filePath: string): string {
  const resolved = resolve(workspaceRoot, filePath);
  if (!isInside(workspaceRoot, resolved)) throw new Error("filePath must stay inside the workspace");
  const realPath = realpathSync(resolved);
  if (!isInside(workspaceRealPath, realPath)) throw new Error("filePath must stay inside the workspace");
  return realPath;
}

function readSource(filePath: string): { path: string; source: string } {
  const path = sourcePath(filePath);
  return { path, source: readFileSync(path, "utf8") };
}

server.registerTool("zod_scan", {
  title: "Scan Zod schemas",
  description: "Scan TypeScript Zod schemas for deterministic ZOD-001 through ZOD-011 defects.",
  inputSchema: { filePath: z.string().min(1) },
}, async ({ filePath }) => {
  const file = readSource(filePath);
  return text({ filePath, diagnostics: scanZodSource(file.path, file.source) });
});

server.registerTool("zod_heal", {
  title: "Preview deterministic Zod repairs",
  description: "Return a healed source preview and remaining diagnostics. The MCP tool does not edit files.",
  inputSchema: { filePath: z.string().min(1) },
}, async ({ filePath }) => text({ filePath, ...applyZodFixes(filePath, readSource(filePath).source) }));

server.registerTool("zod_preview", {
  title: "Preview Zod as JSON Schema",
  description: "Resolve Zod object composition into deterministic JSON Schema-compatible metadata.",
  inputSchema: { filePath: z.string().min(1), schemaName: z.string().optional() },
}, async ({ filePath, schemaName }) => text({ filePath, ...previewZodAsJsonSchema(filePath, readSource(filePath).source, schemaName) }));

server.registerTool("zod_fuzz", {
  title: "Generate Zod boundary payloads",
  description: "Generate deterministic boundary, null, undefined, and shape payload candidates from Zod constraints.",
  inputSchema: { filePath: z.string().min(1), schemaName: z.string().optional() },
}, async ({ filePath, schemaName }) => text({ filePath, ...fuzzZodSchemas(filePath, readSource(filePath).source, schemaName) }));

server.registerTool("zod_compile_llm_schema", {
  title: "Compile a Zod schema for an LLM provider",
  description: "Compile resolved Zod fields to strict JSON Schema for openai, anthropic, gemini, or universal consumers.",
  inputSchema: { filePath: z.string().min(1), schemaName: z.string().min(1), provider: z.enum(["openai", "anthropic", "gemini", "universal"]).default("universal") },
}, async ({ filePath, schemaName, provider }) => text({ filePath, ...compileZodForLlmProvider(filePath, readSource(filePath).source, schemaName, provider) }));

server.registerTool("zod_slice", {
  title: "Slice a Zod schema dependency graph",
  description: "Return the minimal schema declaration snippets and dependency names for one Zod schema.",
  inputSchema: { filePath: z.string().min(1), schemaName: z.string().min(1) },
}, async ({ filePath, schemaName }) => text({ filePath, ...sliceZodSchema(filePath, readSource(filePath).source, schemaName) }));

server.connect(new StdioServerTransport()).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

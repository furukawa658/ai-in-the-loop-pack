import path from "node:path";
import readline from "node:readline";
import { healVisualTarget, readVisualMarkdown } from "./actions.js";
import { OcrXrayRunner } from "./runner.js";
import { scanVisualTarget } from "./scanner.js";

interface Request { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
const workspaceRoot = path.resolve(process.env.OCR_XRAY_WORKSPACE_ROOT ?? process.cwd());
const extensionRoot = process.env.OCR_XRAY_EXTENSION_ROOT ?? process.cwd();

function send(value: unknown): void { process.stdout.write(`${JSON.stringify(value)}\n`); }
function definitions(): unknown[] {
  return [
    { name: "ocrx_read", description: "Read an image or scanned PDF as glossary-corrected Markdown with tables and repository context.", inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" }, pages: { type: "string" } } } },
    { name: "ocrx_scan", description: "Scan visual assets with OCR-001 through OCR-007 and optional expected-text checks.", inputSchema: { type: "object", required: ["paths"], properties: { paths: { type: "array", items: { type: "string" } }, pages: { type: "string" }, expectTexts: { type: "array", items: { type: "string" } } } } },
    { name: "ocrx_heal", description: "Create OCR sidecars and separate redaction copies without modifying original visual assets.", inputSchema: { type: "object", required: ["paths"], properties: { paths: { type: "array", items: { type: "string" } }, redactPii: { type: "boolean", default: true }, sidecar: { type: "boolean", default: true } } } },
    { name: "ocrx_glossary", description: "Build or update the local repository glossary used by OCR-X-RAY.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["build"], default: "build" } } } }
  ];
}
function resolve(value: string): string { return path.isAbsolute(value) ? value : path.resolve(workspaceRoot, value); }
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "ocrx_read") {
    return readVisualMarkdown(resolve(String(args.path ?? "")), workspaceRoot, { extensionRoot, pages: typeof args.pages === "string" ? args.pages : undefined });
  }
  if (name === "ocrx_scan") {
    const paths = Array.isArray(args.paths) ? args.paths.map((value) => resolve(String(value))) : [];
    const expectTexts = Array.isArray(args.expectTexts) ? args.expectTexts.map(String) : [];
    return Promise.all(paths.map(async (target) => (await scanVisualTarget(target, {
      extensionRoot,
      pages: typeof args.pages === "string" ? args.pages : undefined,
      expectTexts
    }, workspaceRoot)).scan));
  }
  if (name === "ocrx_heal") {
    const paths = Array.isArray(args.paths) ? args.paths.map((value) => resolve(String(value))) : [];
    return Promise.all(paths.map((target) => healVisualTarget(target, workspaceRoot, {
      extensionRoot,
      redactPii: args.redactPii !== false,
      sidecar: args.sidecar !== false
    })));
  }
  if (name === "ocrx_glossary") return new OcrXrayRunner({ extensionRoot }).glossary(workspaceRoot);
  throw new Error(`Unknown OCR-X-RAY tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    console.error("OCR-X-RAY MCP JSON parse error:", error instanceof Error ? error.message : String(error));
    return;
  }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ocr-xray", version: "0.2.1" } } });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } });
      return;
    }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "OCRX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

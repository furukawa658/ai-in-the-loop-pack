import path from "node:path";
import readline from "node:readline";
import { checkOpenApiContract } from "./contract.js";
import { scanOpenApiProject } from "./project.js";
import { repairOpenApi } from "./repair.js";
import { probeOpenApiFile } from "./runtime.js";
import { scanOpenApi } from "./scanner.js";
import { sliceOpenApiFile } from "./slicer.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function resolveTarget(value: unknown): string {
  return path.resolve(process.env.OPENAPIX_WORKSPACE_ROOT || process.cwd(), String(value ?? ""));
}

function tools(): unknown[] {
  return [
    { name: "openapi_scan", description: "Scan one OpenAPI 3.1 YAML or JSON specification for OAPI-000 through OAPI-012.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "openapi_heal", description: "Apply bounded deterministic edits, rescan, and roll back a regressed repair.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, maxPasses: { type: "number", default: 3 } } } },
    { name: "openapi_scan_project", description: "Traverse split local $ref files and JSON Pointers, including OAPI-013 cycle checks.", inputSchema: { type: "object", required: ["entryFilePath"], properties: { entryFilePath: { type: "string" }, maxFiles: { type: "number" }, maxBytes: { type: "number" } } } },
    { name: "openapi_check_drift", description: "Compare OpenAPI routes and schemas with C# and TypeScript implementation code (OAPI-014 and OAPI-015).", inputSchema: { type: "object", required: ["specFilePath", "codeDir"], properties: { specFilePath: { type: "string" }, codeDir: { type: "string" }, maxFiles: { type: "number" } } } },
    { name: "openapi_probe", description: "Probe a running localhost API. GET-only by default; non-GET requests require safeMethodsOnly=false (OAPI-016).", inputSchema: { type: "object", required: ["specFilePath", "baseUrl"], properties: { specFilePath: { type: "string" }, baseUrl: { type: "string" }, safeMethodsOnly: { type: "boolean", default: true }, authHeader: { type: "string" }, timeoutMs: { type: "number" }, maxRequests: { type: "number" }, maxResponseBytes: { type: "number", default: 1048576 } } } },
    { name: "openapi_slice", description: "Extract selected OpenAPI paths and transitively referenced components for focused AI-agent context.", inputSchema: { type: "object", required: ["filePath", "pathPrefixes"], properties: { filePath: { type: "string" }, pathPrefixes: { type: "array", items: { type: "string" } }, outputFile: { type: "string" } } } }
  ];
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "openapi_scan") return scanOpenApi(resolveTarget(args.filePath));
  if (name === "openapi_heal") return repairOpenApi(resolveTarget(args.filePath), typeof args.maxPasses === "number" ? args.maxPasses : 3);
  if (name === "openapi_scan_project") return scanOpenApiProject(resolveTarget(args.entryFilePath), { maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined, maxBytes: typeof args.maxBytes === "number" ? args.maxBytes : undefined });
  if (name === "openapi_check_drift") return { issues: await checkOpenApiContract(resolveTarget(args.specFilePath), resolveTarget(args.codeDir), { maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined }) };
  if (name === "openapi_probe") return probeOpenApiFile(resolveTarget(args.specFilePath), String(args.baseUrl ?? ""), { safeMethodsOnly: args.safeMethodsOnly === false ? false : true, authHeader: typeof args.authHeader === "string" ? args.authHeader : undefined, timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined, maxRequests: typeof args.maxRequests === "number" ? args.maxRequests : undefined, maxResponseBytes: typeof args.maxResponseBytes === "number" ? args.maxResponseBytes : undefined });
  if (name === "openapi_slice") return sliceOpenApiFile(resolveTarget(args.filePath), Array.isArray(args.pathPrefixes) ? args.pathPrefixes.map(String) : [], typeof args.outputFile === "string" ? resolveTarget(args.outputFile) : undefined);
  throw new Error(`Unknown tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "openapi-xray", version: "0.1.0" } } });
    } else if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: tools() } });
    } else if (request.method === "tools/call") {
      const parameters = request.params ?? {};
      const result = await call(String(parameters.name ?? ""), (parameters.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
    } else {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
    }
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "OPENAPIX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

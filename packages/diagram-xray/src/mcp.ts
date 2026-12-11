import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { diagramxCompose, type DiagramComposeInput } from "./composer.js";
import { repairDiagram, scanDiagram } from "./scanner.js";

interface Request { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
function send(value: unknown): void { process.stdout.write(`${JSON.stringify(value)}\n`); }
async function discover(root: string, directory = root, found: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 6 || found.length >= 100) return found;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist", "dist-ts"].includes(entry.name)) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) await discover(root, target, found, depth + 1);
      else if ([".mmd", ".mermaid", ".svg", ".md", ".drawio", ".dio"].includes(path.extname(entry.name).toLowerCase())) found.push(target);
    }
  } catch { return found; }
  return found;
}
function definitions(): unknown[] { return [
  { name: "diagramx_compose", description: "Compile logical diagram nodes, edges, and groups into deterministic human-readable Mermaid or draw.io with a bounded self-scan.", inputSchema: { type: "object", required: ["nodes"], properties: { format: { type: "string", enum: ["mermaid", "drawio"], default: "mermaid" }, intent: { type: "string", enum: ["auto", "architecture", "workflow", "state"], default: "auto" }, maxNodesPerDiagram: { type: "number", default: 18, minimum: 4, maximum: 40 }, groups: { type: "array", items: { type: "object", required: ["id", "label"], properties: { id: { type: "string" }, label: { type: "string" }, tier: { type: "number", minimum: 0, maximum: 10 } } } }, nodes: { type: "array", minItems: 1, items: { type: "object", required: ["id", "label"], properties: { id: { type: "string" }, label: { type: "string" }, role: { type: "string", enum: ["actor", "process", "decision", "datastore", "external", "note"] }, groupId: { type: "string" }, emphasis: { type: "string", enum: ["normal", "primary", "warning"] } } } }, edges: { type: "array", items: { type: "object", required: ["from", "to"], properties: { from: { type: "string" }, to: { type: "string" }, label: { type: "string" }, kind: { type: "string", enum: ["sync", "async", "data", "fallback"] } } } } } } },
  { name: "diagramx_scan", description: "Scan Mermaid, SVG, draw.io, and supported Markdown diagrams for silent AI-generated syntax and layout defects.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
  { name: "diagramx_repair", description: "Apply bounded deterministic repairs to Mermaid source.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
  { name: "diagramx_scan_workspace", description: "Scan Mermaid, SVG, and Markdown diagram sources in a workspace.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxFiles: { type: "number", default: 30, minimum: 1, maximum: 100 } } } },
  { name: "diagramx_diff_scans", description: "Compare two DIAGRAM-X-RAY reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } }
]; }
async function readReport(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "diagramx_compose") return diagramxCompose(args as unknown as DiagramComposeInput);
  if (name === "diagramx_scan") return scanDiagram(String(args.filePath ?? ""));
  if (name === "diagramx_repair") return repairDiagram(String(args.filePath ?? ""));
  if (name === "diagramx_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.DIAGRAMX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(100, args.maxFiles)) : 30;
    const files = (await discover(root)).sort().slice(0, maxFiles);
    return { workspaceRoot: root, scannedCount: files.length, results: await Promise.all(files.map((file) => scanDiagram(file))) };
  }
  if (name === "diagramx_diff_scans") return diffScanResults(await readReport(String(args.baseReportPath ?? "")), await readReport(String(args.targetReportPath ?? "")));
  throw new Error(`Unknown tool: ${name}`);
}
readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") { send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "diagram-xray", version: "0.2.0" } } }); return; }
    if (request.method === "tools/list") { send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } }); return; }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "DIAGRAMX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

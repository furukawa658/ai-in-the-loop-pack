import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { scanWorkflow } from "./scanner.js";

interface Request { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
function send(value: unknown): void { process.stdout.write(`${JSON.stringify(value)}\n`); }
async function workflows(root: string): Promise<string[]> {
  const output: string[] = [];
  const workflowRoot = path.join(root, ".github", "workflows");
  try {
    for (const entry of await readdir(workflowRoot, { withFileTypes: true })) {
      if (entry.isFile() && [".yml", ".yaml"].includes(path.extname(entry.name).toLowerCase())) output.push(path.join(workflowRoot, entry.name));
    }
  } catch { return output; }
  return output.sort();
}
function definitions(): unknown[] {
  return [
    { name: "pipex_scan", description: "Scan a GitHub Actions workflow without network access.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, workspaceRoot: { type: "string" } } } },
    { name: "pipex_scan_workspace", description: "Scan .github/workflows definitions in a workspace.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 } } } },
    { name: "pipex_diff_scans", description: "Compare two PIPE-X-RAY reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } }
  ];
}
async function readReport(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "pipex_scan") {
    const filePath = String(args.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    return scanWorkflow(filePath, { workspaceRoot: args.workspaceRoot ? String(args.workspaceRoot) : undefined });
  }
  if (name === "pipex_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.PIPEX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(100, args.maxFiles)) : 20;
    const files = await workflows(root);
    const results: ScanResult[] = [];
    for (const file of files.slice(0, maxFiles)) results.push(await scanWorkflow(file, { workspaceRoot: root }));
    return { workspaceRoot: root, discoveredCount: files.length, scannedCount: results.length, results };
  }
  if (name === "pipex_diff_scans") {
    const base = String(args.baseReportPath ?? "");
    const target = String(args.targetReportPath ?? "");
    if (!base || !target) throw new Error("baseReportPath and targetReportPath are required.");
    return diffScanResults(await readReport(base), await readReport(target));
  }
  throw new Error(`Unknown tool: ${name}`);
}
process.stdin.setEncoding("utf8");
readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") { send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "pipe-xray", version: "0.1.0" } } }); return; }
    if (request.method === "tools/list") { send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } }); return; }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "PIPEX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

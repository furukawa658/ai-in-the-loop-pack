import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairPdf, scanPdf } from "./scanner.js";
interface Request { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
function send(value: unknown): void { process.stdout.write(`${JSON.stringify(value)}\n`); }
async function discover(directory: string, found: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 6 || found.length >= 100) return found;
  try { for (const entry of await readdir(directory, { withFileTypes: true })) { if ([".git", "node_modules", "dist", "dist-ts"].includes(entry.name)) continue; const target = path.join(directory, entry.name); if (entry.isDirectory()) await discover(target, found, depth + 1); else if (path.extname(entry.name).toLowerCase() === ".pdf") found.push(target); } } catch { return found; }
  return found;
}
function definitions(): unknown[] { return [
  { name: "pdfx_scan", description: "Scan a PDF without rendering it for font, margin, blank-page, link, metadata, and image-DPI risks.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
  { name: "pdfx_repair", description: "Apply bounded PDF repairs for conclusively blank pages and placeholder or personal metadata.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
  { name: "pdfx_scan_workspace", description: "Scan PDF files in a workspace.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 } } } },
  { name: "pdfx_diff_scans", description: "Compare two PDF-X-RAY reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } }
]; }
async function report(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "pdfx_scan") return scanPdf(String(args.filePath ?? ""));
  if (name === "pdfx_repair") return repairPdf(String(args.filePath ?? ""));
  if (name === "pdfx_scan_workspace") { const root = path.resolve(String(args.workspaceRoot ?? process.env.PDFX_WORKSPACE_ROOT ?? process.cwd())); const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(100, args.maxFiles)) : 20; const files = (await discover(root)).sort().slice(0, maxFiles); return { workspaceRoot: root, scannedCount: files.length, results: await Promise.all(files.map((file) => scanPdf(file))) }; }
  if (name === "pdfx_diff_scans") return diffScanResults(await report(String(args.baseReportPath ?? "")), await report(String(args.targetReportPath ?? "")));
  throw new Error(`Unknown tool: ${name}`);
}
readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request; try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") { send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "pdf-xray", version: "0.1.4" } } }); return; }
    if (request.method === "tools/list") { send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } }); return; }
    if (request.method === "tools/call") { const params = request.params ?? {}; const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>); send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } }); return; }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) { send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "PDFX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } }); }
});

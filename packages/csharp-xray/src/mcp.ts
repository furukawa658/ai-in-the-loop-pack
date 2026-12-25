import { readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { verifyCsharpChange } from "./change.js";
import { scanCsharpProject } from "./project.js";
import { repairCsharp } from "./repair.js";
import { scanCsharp } from "./scanner.js";
import { inspectCsharpStructure } from "./structure.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function definitions(): unknown[] {
  return [
    { name: "csx_scan", description: "Scan a C#, project, or web.config file with deterministic CS-001 through CS-018 checks.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "csx_repair", description: "Apply safe deterministic C# source repairs and verify by rescanning.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "csx_scan_project", description: "Scan an entire C# project and verify cross-file DI rules CS-019 through CS-021.", inputSchema: { type: "object", required: ["rootDir"], properties: { rootDir: { type: "string" }, maxFiles: { type: "number", default: 1000 } } } },
    { name: "csx_inspect_structure", description: "Inspect C# endpoints, DbContext shape, DI registrations, authorization, and IIS configuration.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "csx_diff_scans", description: "Compare two CSHARP-X-RAY scan reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } },
    { name: "csx_verify_change", description: "Verify a C# Git change and return findings introduced on changed lines.", inputSchema: { type: "object", properties: { rootDir: { type: "string" }, baseRef: { type: "string", default: "HEAD" } } } }
  ];
}

async function report(filePath: unknown): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(String(filePath ?? "")), "utf8")) as ScanResult;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = typeof args[key] === "string" ? args[key].trim() : "";
  if (!value) throw new Error(`${key} must be a non-empty string.`);
  return value;
}

function workspaceRoot(args: Record<string, unknown>): string {
  const explicit = typeof args.rootDir === "string" ? args.rootDir.trim() : "";
  const configured = process.env.CSX_WORKSPACE_ROOT?.trim() ?? "";
  const root = explicit || configured;
  if (!root) throw new Error("rootDir is required when no workspace root is configured.");
  return root;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "csx_scan") return scanCsharp(requiredString(args, "filePath"));
  if (name === "csx_repair") return repairCsharp(requiredString(args, "filePath"));
  if (name === "csx_scan_project") {
    const maxFiles = typeof args.maxFiles === "number" ? args.maxFiles : 1000;
    if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 10000) throw new Error("maxFiles must be an integer from 1 to 10000.");
    return (await scanCsharpProject(workspaceRoot(args), { maxFiles })).scan;
  }
  if (name === "csx_inspect_structure") return inspectCsharpStructure(requiredString(args, "filePath"));
  if (name === "csx_diff_scans") return diffScanResults(await report(args.baseReportPath), await report(args.targetReportPath));
  if (name === "csx_verify_change") return verifyCsharpChange(workspaceRoot(args), typeof args.baseRef === "string" ? args.baseRef : "HEAD");
  throw new Error(`Unknown tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "csharp-xray", version: "0.2.1" } } });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } });
      return;
    }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "CSX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

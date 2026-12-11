import { readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { inspectBlazorImpact, inspectBlazorMap, scanBlazorProject } from "./project.js";
import { repairBlazorTarget } from "./repair.js";
import { scaffoldBlazor } from "./scaffold.js";
import { scanBlazor } from "./scanner.js";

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
    { name: "blazorx_scan", description: "Scan a Blazor file or project with deterministic BLZ-001 through BLZ-016 checks.", inputSchema: { type: "object", required: ["targetPath"], properties: { targetPath: { type: "string" }, maxFiles: { type: "number", default: 1000 } } } },
    { name: "blazorx_heal", description: "Apply bounded safe repairs to a Blazor file or project with stale-state, rescan, regression, and rollback guards.", inputSchema: { type: "object", required: ["targetPath"], properties: { targetPath: { type: "string" }, defaultRenderMode: { type: "string", enum: ["InteractiveServer", "InteractiveWebAssembly", "InteractiveAuto"] }, maxFiles: { type: "number", default: 1000 } } } },
    { name: "blazorx_map", description: "Return compressed Blazor page, component, render-mode, DI, and cascade topology.", inputSchema: { type: "object", required: ["rootDir"], properties: { rootDir: { type: "string" }, maxFiles: { type: "number", default: 1000 } } } },
    { name: "blazorx_impact", description: "Return parent components and affected routes for a changed Blazor component.", inputSchema: { type: "object", required: ["rootDir", "component"], properties: { rootDir: { type: "string" }, component: { type: "string" }, maxFiles: { type: "number", default: 1000 } } } },
    { name: "blazorx_scaffold", description: "Generate a .NET 10 Blazor page with Bootstrap 5, validation, cancellation, and IDisposable cleanup.", inputSchema: { type: "object", required: ["directory", "componentName", "route"], properties: { directory: { type: "string" }, componentName: { type: "string" }, route: { type: "string" }, overwrite: { type: "boolean", default: false } } } },
    { name: "blazorx_diff_scans", description: "Compare two BLAZOR-X-RAY scan reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } }
  ];
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = typeof args[key] === "string" ? args[key].trim() : "";
  if (!value) throw new Error(`${key} must be a non-empty string.`);
  return value;
}

function maxFiles(args: Record<string, unknown>): number {
  const value = typeof args.maxFiles === "number" ? args.maxFiles : 1000;
  if (!Number.isInteger(value) || value < 1 || value > 10000) throw new Error("maxFiles must be an integer from 1 to 10000.");
  return value;
}

function options(args: Record<string, unknown>): { maxFiles: number; defaultRenderMode?: "InteractiveServer" | "InteractiveWebAssembly" | "InteractiveAuto" } {
  const mode = typeof args.defaultRenderMode === "string" ? args.defaultRenderMode : undefined;
  if (mode && mode !== "InteractiveServer" && mode !== "InteractiveWebAssembly" && mode !== "InteractiveAuto") throw new Error("defaultRenderMode is invalid.");
  return {
    maxFiles: maxFiles(args),
    ...(mode ? { defaultRenderMode: mode as "InteractiveServer" | "InteractiveWebAssembly" | "InteractiveAuto" } : {})
  };
}

async function report(filePath: unknown): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(String(filePath ?? "")), "utf8")) as ScanResult;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "blazorx_scan") {
    const target = requiredString(args, "targetPath");
    const information = await import("node:fs/promises").then((module) => module.stat(target));
    return information.isDirectory() ? (await scanBlazorProject(target, options(args))).scan : scanBlazor(target, options(args));
  }
  if (name === "blazorx_heal") return repairBlazorTarget(requiredString(args, "targetPath"), options(args));
  if (name === "blazorx_map") return inspectBlazorMap(requiredString(args, "rootDir"), options(args));
  if (name === "blazorx_impact") return inspectBlazorImpact(requiredString(args, "rootDir"), requiredString(args, "component"), options(args));
  if (name === "blazorx_scaffold") return scaffoldBlazor(requiredString(args, "directory"), requiredString(args, "componentName"), requiredString(args, "route"), args.overwrite === true);
  if (name === "blazorx_diff_scans") return diffScanResults(await report(args.baseReportPath), await report(args.targetReportPath));
  throw new Error(`Unknown tool: ${name}`);
}

export function runMcpServer(): void {
  readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
    if (!line.trim()) return;
    let request: Request;
    try { request = JSON.parse(line) as Request; } catch { return; }
    if (request.id === undefined || request.id === null) return;
    try {
      if (request.method === "initialize") {
        send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "blazor-xray", version: "0.1.0" } } });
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
      send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "BLZ_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
    }
  });
}

runMcpServer();

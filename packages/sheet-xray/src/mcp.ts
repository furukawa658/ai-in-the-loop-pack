import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { scanSheet } from "./scanner.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function listSpreadsheetFiles(root: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && [".xlsx", ".csv"].includes(path.extname(entry.name).toLowerCase())) {
        output.push(fullPath);
      }
    }
  }
  await visit(root);
  return output.sort();
}

function tools(): unknown[] {
  return [
    {
      name: "sheetx_scan",
      description: "Scan an XLSX or CSV file and return normalized workbook, sheet, cell, formula, reference, and anomaly evidence.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          includeHidden: { type: "boolean", default: true },
          csvDelimiter: { type: "string" }
        }
      }
    },
    {
      name: "sheetx_scan_workspace",
      description: "Find and scan XLSX and CSV files below a workspace root.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 },
          includeHidden: { type: "boolean", default: true }
        }
      }
    },
    {
      name: "sheetx_diff_scans",
      description: "Compare saved SHEET-X-RAY reports.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath", "targetReportPath"],
        properties: {
          baseReportPath: { type: "string" },
          targetReportPath: { type: "string" }
        }
      }
    }
  ];
}

async function readReport(reportPath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as ScanResult;
}

async function callTool(name: string, argumentsValue: Record<string, unknown>): Promise<unknown> {
  if (name === "sheetx_scan") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) {
      throw new Error("filePath is required.");
    }
    return scanSheet(filePath, {
      includeHidden: argumentsValue.includeHidden !== false,
      csvDelimiter: argumentsValue.csvDelimiter ? String(argumentsValue.csvDelimiter) : undefined
    });
  }

  if (name === "sheetx_scan_workspace") {
    const workspaceRoot = path.resolve(String(argumentsValue.workspaceRoot ?? process.env.SHEETX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof argumentsValue.maxFiles === "number"
      ? Math.max(1, Math.min(100, argumentsValue.maxFiles))
      : 20;
    const files = await listSpreadsheetFiles(workspaceRoot);
    const results: ScanResult[] = [];
    for (const filePath of files.slice(0, maxFiles)) {
      results.push(await scanSheet(filePath, { includeHidden: argumentsValue.includeHidden !== false }));
    }
    return { workspaceRoot, discoveredCount: files.length, scannedCount: results.length, results };
  }

  if (name === "sheetx_diff_scans") {
    const baseReportPath = String(argumentsValue.baseReportPath ?? "");
    const targetReportPath = String(argumentsValue.targetReportPath ?? "");
    if (!baseReportPath || !targetReportPath) {
      throw new Error("baseReportPath and targetReportPath are required.");
    }
    return diffScanResults(await readReport(baseReportPath), await readReport(targetReportPath));
  }

  throw new Error(`Unknown tool: ${name}`);
}

process.stdin.setEncoding("utf8");
const input = readline.createInterface({ input: process.stdin, terminal: false });
input.on("line", async (line: string) => {
  if (!line.trim()) {
    return;
  }
  let request: JsonRpcRequest;
  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }
  if (request.id === undefined || request.id === null) {
    return;
  }
  try {
    if (request.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "sheet-xray", version: "0.1.4" }
        }
      });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: tools() } });
      return;
    }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await callTool(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ code: "SHEETX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }]
      }
    });
  }
});

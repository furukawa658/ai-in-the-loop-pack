import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { impactSheet } from "./impact.js";
import { mapSheet } from "./mapper.js";
import { patchSheet } from "./patcher.js";
import { planRepairs } from "./planner.js";
import { scanSheet } from "./scanner.js";
import { findingCounts, fitsMcpResponse, RESPONSE_LIMIT_BYTES, saveReport, summarizeScan } from "./summary.js";
import { traceSheet, type SheetTraceDirection } from "./tracer.js";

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
      description: "Scan an XLSX or CSV file. Returns counts and the highest-priority findings within 50 KB, and saves every finding to reportPath for sheetx_diff_scans.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          includeHidden: { type: "boolean", default: true },
          csvDelimiter: { type: "string" },
          reportPath: { type: "string", description: "New .json file for the full report. Defaults to the OS temp directory." }
        }
      }
    },
    {
      name: "sheetx_scan_workspace",
      description: "Find and scan XLSX and CSV files below a workspace root. Returns per-file counts and the path of each full report.",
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
    },
    {
      name: "sheetx_map",
      description: "Return a token-bounded workbook structure map with ranges, headers, formula patterns, merges, print areas, named ranges, and external-link evidence.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          includeHidden: { type: "boolean", default: true }
        }
      }
    },
    {
      name: "sheetx_trace",
      description: "Trace bounded precedent and dependent cell relationships across worksheets, including named ranges and cycles. Set includeDiagram for a Mermaid flowchart keyed by stable cell IDs.",
      inputSchema: {
        type: "object",
        required: ["filePath", "sheet", "address"],
        properties: {
          filePath: { type: "string" },
          sheet: { type: "string" },
          address: { type: "string" },
          direction: { type: "string", enum: ["precedents", "dependents", "both"], default: "both" },
          includeHidden: { type: "boolean", default: true },
          maxDepth: { type: "number", default: 5, minimum: 0, maximum: 100 },
          maxNodes: { type: "number", default: 1000, minimum: 1, maximum: 10000 },
          includeDiagram: { type: "boolean", default: false }
        }
      }
    },
    {
      name: "sheetx_impact",
      description: "Before editing a cell, range, or column, list the downstream formulas and print areas it reaches, separate cells that need an Excel recalculation from direct edits, and return a Mermaid flowchart keyed by stable cell IDs. Read-only; formulas are not evaluated.",
      inputSchema: {
        type: "object",
        required: ["filePath", "sheet", "target"],
        properties: {
          filePath: { type: "string" },
          sheet: { type: "string" },
          target: { type: "string", description: "Cell (B2), range (B2:D9), or whole columns (B or B:D)." },
          includeHidden: { type: "boolean", default: true },
          maxDepth: { type: "number", default: 100, minimum: 1, maximum: 100 },
          maxNodes: { type: "number", default: 5000, minimum: 1, maximum: 10000 },
          maxListedCells: { type: "number", default: 100, minimum: 0, maximum: 1000, description: "Downstream cells listed one by one. Ranges always cover every traversed cell." }
        }
      }
    },
    {
      name: "sheetx_plan",
      description: "Return read-only repair candidates for numeric-as-text and dominant-formula-pattern findings without changing the workbook.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          includeHidden: { type: "boolean", default: true }
        }
      }
    },
    {
      name: "sheetx_patch",
      description: "Preview or explicitly apply deterministic worksheet layout, print, and freeze-pane patches without changing cell data, formulas, or styles.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          autoFitColumns: { type: "boolean", default: true },
          fitPageWidth: { type: "boolean", default: false },
          freezeHeader: { type: "boolean", default: false },
          apply: { type: "boolean", default: false },
          outputPath: { type: "string" }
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
    const report = await scanSheet(filePath, {
      includeHidden: argumentsValue.includeHidden !== false,
      csvDelimiter: argumentsValue.csvDelimiter ? String(argumentsValue.csvDelimiter) : undefined
    });
    const reportPath = argumentsValue.reportPath ? String(argumentsValue.reportPath) : undefined;
    return summarizeScan(report, await saveReport(report, reportPath));
  }

  if (name === "sheetx_scan_workspace") {
    const workspaceRoot = path.resolve(String(argumentsValue.workspaceRoot ?? process.env.SHEETX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof argumentsValue.maxFiles === "number"
      ? Math.max(1, Math.min(100, argumentsValue.maxFiles))
      : 20;
    const files = await listSpreadsheetFiles(workspaceRoot);
    const results: unknown[] = [];
    let scannedCount = 0;
    for (const filePath of files.slice(0, maxFiles)) {
      const report = await scanSheet(filePath, { includeHidden: argumentsValue.includeHidden !== false });
      scannedCount += 1;
      const entry = {
        targetPath: report.targetPath,
        summary: report.summary,
        findingCounts: findingCounts(report),
        reportPath: await saveReport(report)
      };
      const candidate = {
        workspaceRoot,
        discoveredCount: files.length,
        scannedCount,
        omittedResultCount: scannedCount - results.length,
        results: [...results, entry]
      };
      if (fitsMcpResponse(candidate, RESPONSE_LIMIT_BYTES)) results.push(entry);
    }
    return { workspaceRoot, discoveredCount: files.length, scannedCount, omittedResultCount: scannedCount - results.length, results };
  }

  if (name === "sheetx_diff_scans") {
    const baseReportPath = String(argumentsValue.baseReportPath ?? "");
    const targetReportPath = String(argumentsValue.targetReportPath ?? "");
    if (!baseReportPath || !targetReportPath) {
      throw new Error("baseReportPath and targetReportPath are required.");
    }
    return diffScanResults(await readReport(baseReportPath), await readReport(targetReportPath));
  }

  if (name === "sheetx_map") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    return mapSheet(filePath, { includeHidden: argumentsValue.includeHidden !== false });
  }

  if (name === "sheetx_trace") {
    const filePath = String(argumentsValue.filePath ?? "");
    const sheet = String(argumentsValue.sheet ?? "");
    const address = String(argumentsValue.address ?? "");
    if (!filePath || !sheet || !address) throw new Error("filePath, sheet, and address are required.");
    const directionValue = String(argumentsValue.direction ?? "both");
    if (!(["precedents", "dependents", "both"] as string[]).includes(directionValue)) {
      throw new Error(`Unsupported trace direction: ${directionValue}.`);
    }
    return traceSheet(filePath, {
      sheet,
      address,
      direction: directionValue as SheetTraceDirection,
      includeHidden: argumentsValue.includeHidden !== false,
      maxDepth: typeof argumentsValue.maxDepth === "number" ? argumentsValue.maxDepth : undefined,
      maxNodes: typeof argumentsValue.maxNodes === "number" ? argumentsValue.maxNodes : undefined,
      includeDiagram: argumentsValue.includeDiagram === true
    });
  }

  if (name === "sheetx_impact") {
    const filePath = String(argumentsValue.filePath ?? "");
    const sheet = String(argumentsValue.sheet ?? "");
    const target = String(argumentsValue.target ?? "");
    if (!filePath || !sheet || !target) throw new Error("filePath, sheet, and target are required.");
    return impactSheet(filePath, {
      sheet,
      target,
      includeHidden: argumentsValue.includeHidden !== false,
      maxDepth: typeof argumentsValue.maxDepth === "number" ? argumentsValue.maxDepth : undefined,
      maxNodes: typeof argumentsValue.maxNodes === "number" ? argumentsValue.maxNodes : undefined,
      maxListedCells: typeof argumentsValue.maxListedCells === "number" ? argumentsValue.maxListedCells : undefined
    });
  }

  if (name === "sheetx_plan") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    const report = await scanSheet(filePath, { includeHidden: argumentsValue.includeHidden !== false });
    return planRepairs(filePath, report);
  }

  if (name === "sheetx_patch") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    const apply = argumentsValue.apply === true;
    const outputPath = argumentsValue.outputPath ? String(argumentsValue.outputPath) : undefined;
    if (apply && !outputPath) throw new Error("outputPath is required when apply is true.");
    const report = await scanSheet(filePath, { includeHidden: true });
    return patchSheet(filePath, report, {
      autoFitColumns: argumentsValue.autoFitColumns !== false,
      fitPageWidth: argumentsValue.fitPageWidth === true,
      freezeHeader: argumentsValue.freezeHeader === true,
      apply,
      outputPath
    });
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
          serverInfo: { name: "sheet-xray", version: "0.5.0" }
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
      const name = String(params.name ?? "");
      const result = await callTool(name, (params.arguments ?? {}) as Record<string, unknown>);
      // Scan responses are size-bounded, so indentation would waste the budget.
      const text = name.startsWith("sheetx_scan") ? JSON.stringify(result) : JSON.stringify(result, null, 2);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text }] } });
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

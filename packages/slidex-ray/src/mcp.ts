import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult, type XrayPatchSet } from "@ai-in-the-loop/xray-core";
import {
  applySlidePatchSet,
  defaultSlideSnapshotPath,
  rollbackSlidePatch,
  type SlidePatchApplyResult
} from "./patch.js";
import { scanPptx } from "./scanner.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function listPptxFiles(root: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pptx")) {
        output.push(fullPath);
      }
    }
  }
  await visit(root);
  return output.sort();
}

function toolDefinitions(): unknown[] {
  return [
    {
      name: "slidex_scan",
      description: "Scan a PPTX file and return normalized slide, shape, anomaly, and evidence data for an AI agent.",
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
      name: "slidex_scan_workspace",
      description: "Find and scan PPTX files below a workspace root.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 }
        }
      }
    },
    {
      name: "slidex_diff_scans",
      description: "Compare two SLIDEX-RAY JSON scan reports and classify resolved, persisted, and regressed anomalies.",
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
      name: "slidex_apply_patch",
      description: "Validate and apply bounded PPTX geometry or typography patches, then rescan and roll back on regression.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath", "patchSetPath"],
        properties: {
          baseReportPath: { type: "string" },
          patchSetPath: { type: "string" },
          snapshotPath: { type: "string" }
        }
      }
    },
    {
      name: "slidex_rollback",
      description: "Restore a successfully applied PPTX patch from its verified persisted snapshot.",
      inputSchema: {
        type: "object",
        required: ["applyResultPath"],
        properties: {
          applyResultPath: { type: "string" }
        }
      }
    },
    {
      name: "slidex_heal",
      description: "Run one explicitly bounded patch, rescan, and rollback cycle.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath", "patchSetPath"],
        properties: {
          baseReportPath: { type: "string" },
          patchSetPath: { type: "string" },
          snapshotPath: { type: "string" },
          maxAttempts: { type: "number", const: 1, default: 1 }
        }
      }
    }
  ];
}

async function readJson<T>(reportPath: string): Promise<T> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as T;
}

async function applyPatchTool(argumentsValue: Record<string, unknown>): Promise<unknown> {
  const baseReportPath = String(argumentsValue.baseReportPath ?? "");
  const patchSetPath = String(argumentsValue.patchSetPath ?? "");
  if (!baseReportPath || !patchSetPath) {
    throw new Error("baseReportPath and patchSetPath are required.");
  }
  const baseScan = await readJson<ScanResult>(baseReportPath);
  const patchSet = await readJson<XrayPatchSet>(patchSetPath);
  const snapshotPath = argumentsValue.snapshotPath
    ? path.resolve(String(argumentsValue.snapshotPath))
    : defaultSlideSnapshotPath(patchSet.targetPath, patchSet.targetHash);
  return applySlidePatchSet(baseScan, patchSet, { includeHidden: true, snapshotPath });
}

async function callTool(name: string, argumentsValue: Record<string, unknown>): Promise<unknown> {
  if (name === "slidex_scan") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) {
      throw new Error("filePath is required.");
    }
    return scanPptx(filePath, { includeHidden: argumentsValue.includeHidden !== false });
  }

  if (name === "slidex_scan_workspace") {
    const workspaceRoot = path.resolve(String(argumentsValue.workspaceRoot ?? process.env.SLIDEX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof argumentsValue.maxFiles === "number" ? Math.max(1, Math.min(100, argumentsValue.maxFiles)) : 20;
    const files = await listPptxFiles(workspaceRoot);
    const results: ScanResult[] = [];
    for (const file of files.slice(0, maxFiles)) {
      results.push(await scanPptx(file));
    }
    return {
      workspaceRoot,
      discoveredCount: files.length,
      scannedCount: results.length,
      truncated: files.length > results.length,
      results
    };
  }

  if (name === "slidex_diff_scans") {
    const baseReportPath = String(argumentsValue.baseReportPath ?? "");
    const targetReportPath = String(argumentsValue.targetReportPath ?? "");
    if (!baseReportPath || !targetReportPath) {
      throw new Error("baseReportPath and targetReportPath are required.");
    }
    return diffScanResults(await readJson<ScanResult>(baseReportPath), await readJson<ScanResult>(targetReportPath));
  }

  if (name === "slidex_apply_patch") {
    return applyPatchTool(argumentsValue);
  }

  if (name === "slidex_rollback") {
    const applyResultPath = String(argumentsValue.applyResultPath ?? "");
    if (!applyResultPath) {
      throw new Error("applyResultPath is required.");
    }
    return rollbackSlidePatch(await readJson<SlidePatchApplyResult>(applyResultPath), { includeHidden: true });
  }

  if (name === "slidex_heal") {
    const maxAttempts = typeof argumentsValue.maxAttempts === "number" ? argumentsValue.maxAttempts : 1;
    if (!Number.isInteger(maxAttempts) || maxAttempts !== 1) {
      throw new Error("slidex_heal supports exactly one patch attempt in this release.");
    }
    return applyPatchTool(argumentsValue);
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
          serverInfo: { name: "slidex-ray", version: "0.4.1" }
        }
      });
      return;
    }

    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: toolDefinitions() } });
      return;
    }

    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await callTool(
        String(params.name ?? ""),
        (params.arguments ?? {}) as Record<string, unknown>
      );
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
      });
      return;
    }

    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        isError: true,
        content: [{
          type: "text",
          text: JSON.stringify({
            code: "SLIDEX_TOOL_ERROR",
            message: error instanceof Error ? error.message : String(error)
          })
        }]
      }
    });
  }
});

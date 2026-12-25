import { opendir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { createHumanHandoffPacket } from "./handoff.js";
import { scanDocument } from "./scanner.js";
import { readDocumentSlice } from "./slice.js";

const MAX_DISCOVERY_ENTRIES = 10_000;
const MAX_WORKSPACE_SHAPES = 100_000;
const MAX_WORKSPACE_ANOMALIES = 100_000;

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function listMarkdown(root: string, limit: number): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  let truncated = false;
  let visited = 0;
  async function visit(directory: string): Promise<void> {
    const entries = await opendir(directory);
    for await (const entry of entries) {
      if (truncated) return;
      visited += 1;
      if (visited > MAX_DISCOVERY_ENTRIES) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith(".") || ["node_modules", "dist"].includes(entry.name)) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(fullPath);
      else if (entry.isFile() && [".md", ".docx"].includes(path.extname(entry.name).toLowerCase())) {
        if (files.length >= limit) {
          truncated = true;
          return;
        }
        files.push(fullPath);
      }
    }
  }
  await visit(root);
  return { files: files.sort(), truncated };
}

function definitions(): unknown[] {
  return [
    { name: "docx_scan", description: "Scan Markdown or DOCX structure and return normalized blocks and findings.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, maxBytes: { type: "number", minimum: 1, maximum: 104857600 }, maxArchiveEntries: { type: "number", minimum: 1, maximum: 20000 }, maxExpandedBytes: { type: "number", minimum: 1, maximum: 104857600 }, maxXmlEntities: { type: "number", minimum: 1, maximum: 100000 } } } },
    { name: "docx_scan_workspace", description: "Find and scan Markdown files below a workspace root.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 } } } },
    { name: "docx_read_slice", description: "Read one Markdown heading subtree or one DOCX block by stable block ID without modifying the source.", inputSchema: { type: "object", required: ["filePath", "blockId"], properties: { filePath: { type: "string" }, blockId: { type: "string" }, expectedTargetHash: { type: "string", pattern: "^[0-9a-fA-F]{64}$" }, maxChars: { type: "number", minimum: 1, maximum: 1000000 }, maxBlocks: { type: "number", minimum: 1, maximum: 10000 }, resolveReferences: { type: "boolean", default: false } } } },
    { name: "docx_handoff", description: "Create a deterministic question packet for findings that require human source intent without modifying the document.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "docx_diff_scans", description: "Compare two DOC-X-RAY JSON scan reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } }
  ];
}

async function readReport(reportPath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as ScanResult;
}

function positiveIntegerOption(args: Record<string, unknown>, name: string, maximum: number): number | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "docx_scan") {
    const filePath = String(args.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    return scanDocument(filePath, {
      maxBytes: positiveIntegerOption(args, "maxBytes", 100 * 1024 * 1024),
      maxArchiveEntries: positiveIntegerOption(args, "maxArchiveEntries", 20_000),
      maxExpandedBytes: positiveIntegerOption(args, "maxExpandedBytes", 100 * 1024 * 1024),
      maxXmlEntities: positiveIntegerOption(args, "maxXmlEntities", 100_000)
    });
  }
  if (name === "docx_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.DOCX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = positiveIntegerOption(args, "maxFiles", 100) ?? 20;
    const discovery = await listMarkdown(root, maxFiles);
    const results: ScanResult[] = [];
    let shapeCount = 0;
    let anomalyCount = 0;
    let discoveryTruncated = discovery.truncated;
    for (const file of discovery.files) {
      const result = await scanDocument(file);
      const resultShapes = result.units.reduce((count, unit) => count + unit.shapes.length, 0);
      if (shapeCount + resultShapes > MAX_WORKSPACE_SHAPES || anomalyCount + result.anomalies.length > MAX_WORKSPACE_ANOMALIES) {
        discoveryTruncated = true;
        break;
      }
      shapeCount += resultShapes;
      anomalyCount += result.anomalies.length;
      results.push(result);
    }
    return { workspaceRoot: root, discoveredCount: discovery.files.length, scannedCount: results.length, discoveryTruncated, results };
  }
  if (name === "docx_read_slice") {
    if (typeof args.filePath !== "string" || args.filePath.length === 0) throw new Error("filePath must be a non-empty string.");
    if (typeof args.blockId !== "string" || args.blockId.length === 0) throw new Error("blockId must be a non-empty string.");
    if (args.resolveReferences !== undefined && typeof args.resolveReferences !== "boolean") throw new Error("resolveReferences must be a boolean.");
    const filePath = args.filePath;
    const blockId = args.blockId;
    if (args.expectedTargetHash !== undefined && typeof args.expectedTargetHash !== "string") throw new Error("expectedTargetHash must be a string.");
    return readDocumentSlice(filePath, blockId, {
      ...(typeof args.expectedTargetHash === "string" ? { expectedTargetHash: args.expectedTargetHash } : {}),
      maxChars: positiveIntegerOption(args, "maxChars", 1_000_000),
      maxBlocks: positiveIntegerOption(args, "maxBlocks", 10_000),
      resolveReferences: args.resolveReferences === true
    });
  }
  if (name === "docx_handoff") {
    const filePath = String(args.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    return createHumanHandoffPacket(filePath);
  }
  if (name === "docx_diff_scans") {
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
    if (request.method === "initialize") return send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "doc-xray", version: "0.3.1" } } });
    if (request.method === "tools/list") return send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } });
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await callTool(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      return send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "DOCX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

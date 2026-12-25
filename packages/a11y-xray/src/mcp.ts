import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { probePage } from "./cdp.js";
import { repairHtml } from "./repair.js";
import { diffReports, type A11yReport } from "./report.js";
import { scanHtml } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const bestPractice = { type: "boolean", default: false };
const reportPath = { type: "string", description: "Optional .json path that receives the full report for a11yx_diff_scans." };

const definitions = [
  {
    name: "a11yx_scan",
    description: "Scan a local HTML file with axe-core and deterministic focus and ID relationship checks. Page scripts are not executed.",
    inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, bestPractice, reportPath } }
  },
  {
    name: "a11yx_probe",
    description: "Scan the rendered state of an open localhost or file page in a browser started with a loopback CDP port.",
    inputSchema: { type: "object", properties: { cdpEndpoint: { type: "string" }, urlSubstr: { type: "string" }, bestPractice, reportPath } }
  },
  {
    name: "a11yx_repair",
    description: "Apply bounded deterministic HTML repairs (viewport zoom restriction, missing html lang when lang is supplied) and verify by rescan.",
    inputSchema: {
      type: "object",
      required: ["filePath"],
      properties: { filePath: { type: "string" }, lang: { type: "string" }, dryRun: { type: "boolean", default: false }, expectedHash: { type: "string" }, bestPractice }
    }
  },
  {
    name: "a11yx_diff_scans",
    description: "Classify resolved, persisted, and regressed findings between two saved reports of the same mode and profile.",
    inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } }
  }
];

async function readReport(file: unknown): Promise<A11yReport> {
  return JSON.parse(await readFile(path.resolve(String(file ?? "")), "utf8")) as A11yReport;
}

function isReport(text: string): boolean {
  try {
    return (JSON.parse(text) as { provider?: unknown } | null)?.provider === "a11y-xray";
  } catch {
    return false;
  }
}

async function save(report: A11yReport, file: unknown): Promise<A11yReport> {
  if (typeof file !== "string" || !file) return report;
  const target = path.resolve(file);
  if (!target.toLowerCase().endsWith(".json")) throw new Error("A11YX_REPORT_PATH: reportPath must end with .json.");
  const existing = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing !== undefined && !isReport(existing)) {
    throw new Error("A11YX_REPORT_PATH: refusing to overwrite a file that is not an A11Y-X-RAY report.");
  }
  await writeFile(target, JSON.stringify(report, null, 2), "utf8");
  return report;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const strict = args.bestPractice === true;
  const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
  if (name === "a11yx_scan") return save(await scanHtml(String(args.filePath ?? ""), { bestPractice: strict }), args.reportPath);
  if (name === "a11yx_probe") {
    return save(await probePage({ cdpEndpoint: text(args.cdpEndpoint), urlSubstr: text(args.urlSubstr), bestPractice: strict }), args.reportPath);
  }
  if (name === "a11yx_repair") {
    const result = await repairHtml(String(args.filePath ?? ""), {
      lang: text(args.lang), dryRun: args.dryRun === true, expectedHash: text(args.expectedHash), bestPractice: strict
    });
    return { status: result.status, reason: result.reason, actions: result.actions, resolved: result.diff?.resolved, regressed: result.diff?.regressed, after: result.after };
  }
  if (name === "a11yx_diff_scans") return diffReports(await readReport(args.baseReportPath), await readReport(args.targetReportPath));
  throw new Error(`Unknown tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    return;
  }
  if (request?.id === undefined || request.id === null) return;
  try {
    if (request.method === "ping") {
      send({ jsonrpc: "2.0", id: request.id, result: {} });
      return;
    }
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "a11y-xray", version: "0.1.1" } } });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions } });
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
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "A11YX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] }
    });
  }
});

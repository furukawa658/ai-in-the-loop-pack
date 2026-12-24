import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffReports } from "./diff.js";
import { healTypescript } from "./heal.js";
import { impactTypescript } from "./impact.js";
import { mapTypescript } from "./map.js";
import { scanTypescript } from "./scanner.js";
import type { TypescriptReport } from "./types.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

// An empty value means the host has no open folder, so nothing is accessible.
const roots = (process.env.TYPESCRIPT_XRAY_WORKSPACE_ROOT ?? process.cwd()).split(path.delimiter).filter(Boolean).map((item) => path.resolve(item));

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const directory = { type: "string", default: ".", description: "Project directory to analyze." };

const definitions = [
  {
    name: "typescriptx_map",
    description: "Compact TypeScript project map: packages, frameworks, exports, imports, top-level symbols, and runtime import cycles.",
    inputSchema: { type: "object", properties: { path: directory, filter: { type: "string", description: "Keep files whose relative path contains this text." }, maxFiles: { type: "number", default: 200 } } }
  },
  {
    name: "typescriptx_impact",
    description: "Before editing a symbol: list references, callers, dependent files, related tests, and the line ranges an edit should stay within.",
    inputSchema: { type: "object", required: ["filePath", "symbol"], properties: { path: directory, filePath: { type: "string" }, symbol: { type: "string", description: "Top-level name, or Class.member." } } }
  },
  {
    name: "typescriptx_scan",
    description: "Scan for runtime import cycles, package boundary violations, unsafe React/Angular lifecycle patterns, and record the public API surface.",
    inputSchema: { type: "object", properties: { path: directory, reportPath: { type: "string", description: "Optional .json path that receives the full report for typescriptx_diff_scans." } } }
  },
  {
    name: "typescriptx_heal",
    description: "Apply bounded repairs (effect cleanup, type-only import in a cycle), rescan, and roll back on regression. Review with dryRun first.",
    inputSchema: { type: "object", properties: { path: directory, dryRun: { type: "boolean", default: false }, expectedHash: { type: "string" } } }
  },
  {
    name: "typescriptx_diff_scans",
    description: "Classify resolved, persisted, and regressed findings and public API drift between two saved reports.",
    inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } }
  }
];

/** Resolves symlinks of the existing part of a path so the workspace boundary cannot be bypassed. */
async function canonical(value: string): Promise<string> {
  try {
    return await realpath(value);
  } catch {
    const parent = path.dirname(value);
    return parent === value ? value : path.join(await canonical(parent), path.basename(value));
  }
}

async function inside(raw: unknown): Promise<string> {
  const value = typeof raw === "string" && raw.trim() ? raw.trim() : ".";
  if (roots.length === 0) throw new Error("TSX_BOUNDARY: open a workspace folder first.");
  const resolved = path.resolve(roots[0] as string, value);
  const real = await canonical(resolved);
  for (const root of roots) {
    const relative = path.relative(await canonical(root), real);
    if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) return resolved;
  }
  throw new Error("TSX_BOUNDARY: the path is outside the workspace.");
}

async function readReport(file: unknown): Promise<TypescriptReport> {
  return JSON.parse(await readFile(await inside(file), "utf8")) as TypescriptReport;
}

async function save(report: TypescriptReport, file: unknown): Promise<TypescriptReport> {
  if (typeof file !== "string" || !file.trim()) return report;
  const target = await inside(file);
  if (!target.toLowerCase().endsWith(".json")) throw new Error("TSX_REPORT_PATH: reportPath must end with .json.");
  const stats = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (stats?.isSymbolicLink()) throw new Error("TSX_REPORT_PATH: reportPath must not be a symbolic link.");
  const existing = stats ? await readFile(target, "utf8") : undefined;
  if (existing !== undefined && !/"provider":\s*"typescript-xray"/.test(existing)) {
    throw new Error("TSX_REPORT_PATH: refusing to overwrite a file that is not a TYPESCRIPT-X-RAY report.");
  }
  await writeFile(target, JSON.stringify(report, null, 2), "utf8");
  return report;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
  // A misspelled option such as `dry_run` must not silently fall back to writing files.
  const known = definitions.find((item) => item.name === name)?.inputSchema.properties;
  const unknown = known ? Object.keys(args).find((key) => !Object.hasOwn(known, key)) : undefined;
  if (unknown) throw new Error(`TSX_ARGUMENT: unknown argument "${unknown}" for ${name}.`);
  if (name === "typescriptx_diff_scans") return diffReports(await readReport(args.baseReportPath), await readReport(args.targetReportPath));
  const target = await inside(args.path);
  if (name === "typescriptx_map") return mapTypescript(target, { filter: text(args.filter), maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined });
  if (name === "typescriptx_impact") return impactTypescript(target, String(args.filePath ?? ""), String(args.symbol ?? ""));
  if (name === "typescriptx_scan") return save(scanTypescript(target), args.reportPath);
  if (name === "typescriptx_heal") {
    if (args.dryRun !== undefined && typeof args.dryRun !== "boolean") throw new Error("TSX_ARGUMENT: dryRun must be a boolean.");
    if (args.expectedHash !== undefined && typeof args.expectedHash !== "string") throw new Error("TSX_ARGUMENT: expectedHash must be a string.");
    const result = await healTypescript(target, { dryRun: args.dryRun === true, expectedHash: text(args.expectedHash) });
    return {
      status: result.status,
      reason: result.reason,
      files: result.files,
      edits: result.edits,
      resolved: result.diff?.resolved,
      regressed: result.diff?.regressed,
      summary: result.after.summary,
      targetHash: result.after.targetHash
    };
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function handle(line: string): Promise<void> {
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    return;
  }
  if (request?.id === undefined || request.id === null) return;
  const reply = (result: unknown): void => send({ jsonrpc: "2.0", id: request.id, result });
  try {
    if (request.method === "ping") return reply({});
    if (request.method === "initialize") return reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "typescript-xray", version: "0.1.0" } });
    if (request.method === "tools/list") return reply({ tools: definitions });
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    reply({ isError: true, content: [{ type: "text", text: JSON.stringify({ code: "TSX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] });
  }
}

// Serialized so that a repair never overlaps another tool call.
let queue = Promise.resolve();
readline.createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  queue = queue.then(() => handle(line));
});

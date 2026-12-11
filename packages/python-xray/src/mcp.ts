import path from "node:path";
import readline from "node:readline";
import { healPython } from "./heal.js";
import { runPythonImpact } from "./impact.js";
import { runPythonMap } from "./map.js";
import { runPythonScaffold } from "./scaffold.js";
import { scanPython } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const workspaceRoot = process.env.PYTHON_XRAY_WORKSPACE_ROOT?.trim();

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function resolveTarget(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new Error("path must be a non-empty string.");
  return path.isAbsolute(value) ? value : path.resolve(workspaceRoot ?? process.cwd(), value);
}

function definitions(): unknown[] {
  return [
    {
      name: "pythonx_map",
      description: "Return a compact Python project map with signatures, frameworks, God files, and circular imports.",
      inputSchema: { type: "object", properties: { path: { type: "string", default: "." }, includePrivate: { type: "boolean", default: false } } }
    },
    {
      name: "pythonx_impact",
      description: "Trace callers and matching pytest files before changing a Python symbol.",
      inputSchema: { type: "object", required: ["symbol"], properties: { symbol: { type: "string" }, path: { type: "string", default: "." }, filePath: { type: "string" }, maxDepth: { type: "number", default: 2, minimum: 1, maximum: 5 } } }
    },
    {
      name: "pythonx_scaffold",
      description: "Preview convention-aligned Python boilerplate without writing by default.",
      inputSchema: { type: "object", required: ["kind", "name"], properties: { kind: { type: "string", enum: ["service", "router", "model", "repository", "cli", "test"] }, name: { type: "string" }, targetPath: { type: "string" } } }
    },
    {
      name: "pythonx_scan",
      description: "Scan Python for PY-001 through PY-008 and return a deterministic X-RAY ScanResult.",
      inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } }
    },
    {
      name: "pythonx_heal",
      description: "Apply only bounded repair candidates across guarded rounds, with snapshot rollback on regression.",
      inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" }, maxRounds: { type: "number", default: 3, minimum: 1, maximum: 5 }, dryRun: { type: "boolean", default: false } } }
    }
  ];
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const root = resolveTarget(args.path ?? ".");
  if (name === "pythonx_map") {
    const result = await runPythonMap({ rootDir: root, includePrivate: args.includePrivate === true, format: "compact" });
    return { summary: result.summary, text: result.compactText };
  }
  if (name === "pythonx_impact") {
    const result = await runPythonImpact({
      rootDir: root,
      symbol: String(args.symbol ?? ""),
      filePath: typeof args.filePath === "string" ? args.filePath : undefined,
      maxDepth: typeof args.maxDepth === "number" ? args.maxDepth : 2
    });
    return result;
  }
  if (name === "pythonx_scaffold") {
    return runPythonScaffold({
      rootDir: workspaceRoot ?? process.cwd(),
      kind: String(args.kind ?? "service") as "service" | "router" | "model" | "repository" | "cli" | "test",
      name: String(args.name ?? "SampleItem"),
      targetPath: typeof args.targetPath === "string" ? args.targetPath : undefined,
      dryRun: true
    });
  }
  if (name === "pythonx_scan") return scanPython(root);
  if (name === "pythonx_heal") return healPython(root, { maxRounds: typeof args.maxRounds === "number" ? args.maxRounds : 3, dryRun: args.dryRun === true });
  throw new Error(`Unknown tool: ${name}`);
}

async function handleLine(line: string): Promise<void> {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "python-xray", version: "0.1.0" } } });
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
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "PYTHONX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
}

let queue = Promise.resolve();
readline.createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  queue = queue.then(() => handleLine(line));
});

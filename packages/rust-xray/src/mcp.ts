import path from "node:path";
import readline from "node:readline";
import { repairRust } from "./repair.js";
import { scanRust } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const extensionRoot = process.env.RUST_XRAY_EXTENSION_ROOT?.trim();
const workspaceRoot = process.env.RUST_XRAY_WORKSPACE_ROOT?.trim();

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function definitions(): unknown[] {
  return [
    {
      name: "rust_scan",
      description: "Scan Rust source for RUST-001 through RUST-015 and return an X-RAY ScanResult.",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string" },
          addMissingDeps: { type: "boolean", default: false }
        }
      }
    },
    {
      name: "rust_heal",
      description: "Apply only guarded deterministic Rust TextEdits and return before/after scans.",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string" },
          rules: { type: "array", items: { type: "string" } },
          addMissingDeps: { type: "boolean", default: false }
        }
      }
    }
  ];
}

function target(arguments_: Record<string, unknown>): string {
  const raw = typeof arguments_.path === "string" ? arguments_.path.trim() : "";
  if (!raw) throw new Error("path must be a non-empty string.");
  return path.isAbsolute(raw) ? raw : workspaceRoot ? path.resolve(workspaceRoot, raw) : path.resolve(raw);
}

async function call(name: string, arguments_: Record<string, unknown>): Promise<unknown> {
  const options = {
    addMissingDeps: arguments_.addMissingDeps === true,
    rules: Array.isArray(arguments_.rules) ? arguments_.rules.filter((rule): rule is string => typeof rule === "string") : undefined
  };
  if (name === "rust_scan") return (await scanRust(target(arguments_), options, extensionRoot)).scan;
  if (name === "rust_heal") return repairRust(target(arguments_), options, extensionRoot);
  throw new Error(`Unknown tool: ${name}`);
}

async function handleLine(line: string): Promise<void> {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "rust-xray", version: "0.1.0" } } });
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
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "RUSTX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
}

let requestQueue = Promise.resolve();
readline.createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  requestQueue = requestQueue.then(() => handleLine(line));
});

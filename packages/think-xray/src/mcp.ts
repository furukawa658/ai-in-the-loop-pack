import path from "node:path";
import readline from "node:readline";
import { scanThink } from "./scanner.js";
import { anchorWorkspace, recordCheckpoint, recordEvent, registerHypothesis } from "./tools.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const workspaceRoot = path.resolve(process.env.THINK_XRAY_WORKSPACE_ROOT?.trim() || process.cwd());

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function definitions(): unknown[] {
  return [
    {
      name: "thinkx_anchor",
      description: "Lock the task goal, kind, allowed paths, and invariants before editing.",
      inputSchema: { type: "object", required: ["goal", "taskKind", "allowedPaths"], properties: { goal: { type: "string" }, taskKind: { type: "string", enum: ["fix", "feature", "refactor", "docs", "chore"] }, allowedPaths: { type: "array", items: { type: "string" } }, invariants: { type: "array", items: { type: "string" } } } }
    },
    {
      name: "thinkx_hypothesize",
      description: "Register a falsifiable hypothesis, exact verification plan, and distinct fallback plan.",
      inputSchema: { type: "object", required: ["statement", "verificationPlan", "fallbackPlan"], properties: { statement: { type: "string" }, verificationPlan: { type: "string" }, fallbackPlan: { type: "string" } } }
    },
    {
      name: "thinkx_record_event",
      description: "Record an edit or execution event into the local cognitive trace and return a fresh scan.",
      inputSchema: { type: "object", required: ["eventType"], properties: { eventType: { type: "string", enum: ["edit", "execution"] }, filePath: { type: "string" }, lineStart: { type: "number" }, lineEnd: { type: "number" }, contentSnippet: { type: "string" }, hadPriorRead: { type: "boolean" }, isNewFile: { type: "boolean" }, command: { type: "string" }, exitCode: { type: "number" }, errorOutput: { type: "string" } } }
    },
    {
      name: "thinkx_scan",
      description: "Scan the current metacognitive trace for THINK-001 through THINK-006.",
      inputSchema: { type: "object", properties: {} }
    },
    {
      name: "thinkx_checkpoint",
      description: "Persist verified progress, rejected hypotheses, and remaining risks to reset context drift.",
      inputSchema: { type: "object", required: ["progressSummary"], properties: { progressSummary: { type: "string" }, rejectedHypotheses: { type: "array", items: { type: "string" } }, remainingRisks: { type: "array", items: { type: "string" } } } }
    }
  ];
}

function call(name: string, args: Record<string, unknown>): unknown {
  if (name === "thinkx_anchor") return anchorWorkspace(workspaceRoot, args);
  if (name === "thinkx_hypothesize") return registerHypothesis(workspaceRoot, args);
  if (name === "thinkx_record_event") return recordEvent(workspaceRoot, args);
  if (name === "thinkx_scan") return scanThink(workspaceRoot);
  if (name === "thinkx_checkpoint") return recordCheckpoint(workspaceRoot, args);
  throw new Error(`Unknown tool: ${name}`);
}

async function handleLine(line: string): Promise<void> {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "think-xray", version: "0.1.2" } } });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } });
      return;
    }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "THINKX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
}

let queue = Promise.resolve();
readline.createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  queue = queue.then(() => handleLine(line));
});

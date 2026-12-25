import path from "node:path";
import readline from "node:readline";
import { UiXrayAdapter } from "./adapter.js";
import type { UiAction, UiScanOptions } from "./types.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const extensionRoot = path.resolve(__dirname, "..");
const adapter = new UiXrayAdapter(extensionRoot);

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function definitions(): unknown[] {
  return [
    {
      name: "ui_scan",
      description: "Scan a Windows application through UIA or a CDP-enabled browser into a compact, deterministic UI AST.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["uia", "cdp"] },
          windowTitle: { type: "string" },
          processName: { type: "string" },
          cdpEndpoint: { type: "string", default: "http://127.0.0.1:9222" },
          urlSubstr: { type: "string" },
          withSomImage: { type: "boolean", default: false },
          roleContains: { type: "string" },
          nameContains: { type: "string" },
          maxElements: { type: "integer", minimum: 1 },
          waitForRole: { type: "string" },
          waitForName: { type: "string" },
          waitTimeoutMs: { type: "integer", minimum: 0, default: 5000 }
        }
      }
    },
    {
      name: "ui_windows",
      description: "List visible Windows and CDP page targets so the agent can select an explicit UI target.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["uia", "cdp"] },
          cdpEndpoint: { type: "string", default: "http://127.0.0.1:9222" }
        }
      }
    },
    {
      name: "ui_snapshot",
      description: "Save the latest UI snapshot as JSON or Markdown for inventory, handoff, and comparison.",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string" },
          format: { type: "string", enum: ["json", "markdown"], default: "json" }
        }
      }
    },
    {
      name: "ui_compare",
      description: "Compare two saved UI snapshot JSON files and report added, removed, and modified elements.",
      inputSchema: {
        type: "object",
        required: ["previousPath", "currentPath"],
        properties: { previousPath: { type: "string" }, currentPath: { type: "string" } }
      }
    },
    {
      name: "ui_history",
      description: "Return the current session's ui_act history, optionally saving it as JSON.",
      inputSchema: { type: "object", properties: { path: { type: "string" } } }
    },
    {
      name: "ui_act",
      description: "Act on an element from the latest ui_scan and return only the compact UI state diff.",
      inputSchema: {
        type: "object",
        required: ["id", "action"],
        properties: {
          id: { type: "integer" },
          action: { type: "string", enum: ["click", "double_click", "type", "focus", "key", "select", "scroll"] },
          text: { type: "string" },
          waitMs: { type: "integer", default: 120 }
        }
      }
    }
  ];
}

async function call(name: string, arguments_: Record<string, unknown>): Promise<string> {
  if (name === "ui_scan") {
    const options = arguments_ as UiScanOptions;
    return adapter.scanText(options);
  }
  if (name === "ui_windows") return JSON.stringify(await adapter.windows(arguments_ as UiScanOptions), null, 2);
  if (name === "ui_snapshot") {
    const filePath = String(arguments_.path ?? "");
    if (!filePath) throw new Error("ui_snapshot requires path");
    return await adapter.saveLatestSnapshot(filePath, arguments_.format === "markdown" ? "markdown" : "json");
  }
  if (name === "ui_compare") {
    const previousPath = String(arguments_.previousPath ?? "");
    const currentPath = String(arguments_.currentPath ?? "");
    if (!previousPath || !currentPath) throw new Error("ui_compare requires previousPath and currentPath");
    return JSON.stringify(await adapter.compareSnapshotFiles(previousPath, currentPath), null, 2);
  }
  if (name === "ui_history") {
    if (typeof arguments_.path === "string" && arguments_.path) return await adapter.saveHistory(arguments_.path);
    return JSON.stringify(adapter.history(), null, 2);
  }
  if (name === "ui_act") {
    const id = Number(arguments_.id);
    const action = String(arguments_.action) as UiAction;
    if (!Number.isInteger(id) || !["click", "double_click", "type", "focus", "key", "select", "scroll"].includes(action)) throw new Error("ui_act requires a valid id and action");
    return adapter.act(id, action, typeof arguments_.text === "string" ? arguments_.text : undefined, Number(arguments_.waitMs ?? 120));
  }
  throw new Error(`Unknown tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    return;
  }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ui-xray", version: "0.3.0" } } });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } });
      return;
    }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const text = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: `UI-X-RAY error: ${error instanceof Error ? error.message : String(error)}` }] } });
  }
});

process.once("exit", () => adapter.dispose());

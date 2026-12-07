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
          withSomImage: { type: "boolean", default: false }
        }
      }
    },
    {
      name: "ui_act",
      description: "Act on an element from the latest ui_scan and return only the compact UI state diff.",
      inputSchema: {
        type: "object",
        required: ["id", "action"],
        properties: {
          id: { type: "integer" },
          action: { type: "string", enum: ["click", "double_click", "type", "focus"] },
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
  if (name === "ui_act") {
    const id = Number(arguments_.id);
    const action = String(arguments_.action) as UiAction;
    if (!Number.isInteger(id) || !["click", "double_click", "type", "focus"].includes(action)) throw new Error("ui_act requires a valid id and action");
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
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ui-xray", version: "0.1.0" } } });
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

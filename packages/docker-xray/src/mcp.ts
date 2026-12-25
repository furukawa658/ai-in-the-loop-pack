import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { RULES } from "./rules.js";
import { assertInsideRoots, DEFAULT_MAX_BYTES, scanDockerfile, scanDockerWorkspace } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MAX_REPORT_BYTES = 16 * 1024 * 1024;

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function configuredRoots(): string[] {
  return (process.env.DOCKERX_WORKSPACE_ROOTS ?? "").split(path.delimiter).map((root) => root.trim()).filter(Boolean);
}

/** A caller-supplied root may narrow the configured roots but never widen them. */
async function effectiveRoots(args: Record<string, unknown>): Promise<string[]> {
  const configured = configuredRoots();
  if (typeof args.workspaceRoot !== "string" || !args.workspaceRoot) return configured;
  const requested = path.resolve(args.workspaceRoot);
  await assertInsideRoots(configured, requested, "workspaceRoot");
  return [requested];
}

function definitions(): unknown[] {
  return [
    {
      name: "dockerx_scan",
      description: "Scan one Dockerfile before building: unpinned images and packages, COPY/ADD sources missing from the build context, and broken stage references. Read-only, no Docker daemon, no network.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string", description: "Absolute Dockerfile path." },
          contextPath: { type: "string", description: "Absolute build context directory. Defaults to the Dockerfile directory." },
          workspaceRoot: { type: "string", description: "Directory that the Dockerfile and build context must stay inside." },
          maxBytes: { type: "number", default: DEFAULT_MAX_BYTES, minimum: 1 }
        }
      }
    },
    {
      name: "dockerx_scan_workspace",
      description: "Find Dockerfile, Dockerfile.*, *.Dockerfile, and Containerfile files in a workspace and scan each with its own directory as build context.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          maxFiles: { type: "number", default: 50, minimum: 1, maximum: 200 },
          maxBytes: { type: "number", default: DEFAULT_MAX_BYTES, minimum: 1 }
        }
      }
    },
    {
      name: "dockerx_diff_scans",
      description: "Compare two DOCKER-X-RAY scan reports and classify findings as resolved, persisted, or regressed.",
      inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } }
    },
    {
      name: "dockerx_explain_rule",
      description: "Explain a DOCKER-X-RAY rule, its rationale, the minimum remediation, and the repair boundary.",
      inputSchema: { type: "object", required: ["ruleId"], properties: { ruleId: { type: "string" } } }
    }
  ];
}

async function readReport(filePath: string, roots: string[]): Promise<ScanResult> {
  if (!filePath) throw new Error("baseReportPath and targetReportPath are required.");
  const resolved = path.resolve(filePath);
  await assertInsideRoots(roots, resolved, "Report");
  const bytes = await readFile(resolved);
  if (bytes.byteLength > MAX_REPORT_BYTES) throw new Error(`Report exceeds the ${MAX_REPORT_BYTES}-byte limit: ${resolved}`);
  return JSON.parse(bytes.toString("utf8")) as ScanResult;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const maxBytes = typeof args.maxBytes === "number" && args.maxBytes > 0 ? args.maxBytes : undefined;
  if (name === "dockerx_scan") {
    return scanDockerfile(String(args.filePath ?? ""), {
      allowedRoots: await effectiveRoots(args),
      contextPath: typeof args.contextPath === "string" && args.contextPath ? args.contextPath : undefined,
      maxBytes
    });
  }
  if (name === "dockerx_scan_workspace") {
    const roots = await effectiveRoots(args);
    let target = process.cwd();
    for (const root of roots) {
      if ((await stat(root).catch(() => undefined))?.isDirectory()) {
        target = root;
        break;
      }
    }
    return scanDockerWorkspace(target, {
      allowedRoots: roots,
      maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined,
      maxBytes
    });
  }
  if (name === "dockerx_diff_scans") {
    const roots = configuredRoots();
    return diffScanResults(await readReport(String(args.baseReportPath ?? ""), roots), await readReport(String(args.targetReportPath ?? ""), roots));
  }
  if (name === "dockerx_explain_rule") {
    const ruleId = String(args.ruleId ?? "").toUpperCase();
    const rule = RULES[ruleId];
    if (!rule) throw new Error(`Unknown DOCKER-X-RAY rule: ${ruleId}. Known rules: ${Object.keys(RULES).join(", ")}`);
    return rule;
  }
  throw new Error(`Unknown tool: ${name}`);
}

process.stdin.setEncoding("utf8");
readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "docker-xray", version: "0.1.0" } } });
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
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "DOCKERX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

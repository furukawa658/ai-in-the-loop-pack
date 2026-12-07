import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairMdx, scanMdx, type MdxScanOptions } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function list(value: string | undefined): string[] {
  return value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
}

function scanOptions(args: Record<string, unknown>): MdxScanOptions {
  return {
    requiredFrontmatterKeys: list(String(args.requiredFrontmatter ?? process.env.MDXX_REQUIRED_FRONTMATTER ?? "title")),
    globalComponents: list(String(args.globalComponents ?? process.env.MDXX_GLOBAL_COMPONENTS ?? ""))
  };
}

async function discover(root: string, directory = root, found: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 8 || found.length >= 200) return found;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist", "dist-ts"].includes(entry.name)) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) await discover(root, target, found, depth + 1);
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".mdx") found.push(target);
    }
  } catch {
    return found;
  }
  return found;
}

function definitions(): unknown[] {
  return [
    {
      name: "mdxx_scan",
      description: "Scan an MDX file with deterministic MDX-001 through MDX-007 checks.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          requiredFrontmatter: { type: "string", description: "Comma-separated required frontmatter keys." },
          globalComponents: { type: "string", description: "Comma-separated globally provided JSX components." }
        }
      }
    },
    {
      name: "mdxx_repair",
      description: "Apply bounded MDX-002 blank-line repairs and return the verification rescan.",
      inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } }
    },
    {
      name: "mdxx_scan_workspace",
      description: "Scan MDX files in a workspace.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          maxFiles: { type: "number", default: 30, minimum: 1, maximum: 200 }
        }
      }
    },
    {
      name: "mdxx_diff_scans",
      description: "Compare two MDX-X-RAY reports.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath", "targetReportPath"],
        properties: {
          baseReportPath: { type: "string" },
          targetReportPath: { type: "string" }
        }
      }
    }
  ];
}

async function readReport(file: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "mdxx_scan") return scanMdx(String(args.filePath ?? ""), scanOptions(args));
  if (name === "mdxx_repair") return repairMdx(String(args.filePath ?? ""), scanOptions(args));
  if (name === "mdxx_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.MDXX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(200, args.maxFiles)) : 30;
    const files = (await discover(root)).sort().slice(0, maxFiles);
    const results = await Promise.all(files.map((file) => scanMdx(file, scanOptions(args))));
    return { workspaceRoot: root, scannedCount: files.length, results };
  }
  if (name === "mdxx_diff_scans") {
    return diffScanResults(
      await readReport(String(args.baseReportPath ?? "")),
      await readReport(String(args.targetReportPath ?? ""))
    );
  }
  throw new Error(`Unknown tool: ${name}`);
}

readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    return;
  }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "mdx-xray", version: "0.1.0" }
        }
      });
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
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        isError: true,
        content: [{
          type: "text",
          text: JSON.stringify({ code: "MDXX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) })
        }]
      }
    });
  }
});

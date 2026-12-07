import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairPlaywright, scanPlaywright, type PlaywrightScanOptions } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function numberOption(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function scanOptions(args: Record<string, unknown>): PlaywrightScanOptions {
  return {
    maxDirectLocatorsInSpec: numberOption(args.maxDirectLocatorsInSpec, 3),
    maxAllowedTimeoutMs: numberOption(args.maxAllowedTimeoutMs, 10_000)
  };
}

function supported(fileName: string): boolean {
  return /\.(?:spec|test)\.[jt]sx?$/i.test(fileName);
}

async function discover(root: string, directory = root, found: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 8 || found.length >= 200) return found;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist", "dist-ts", "build", "coverage", "playwright-report", "test-results"].includes(entry.name)) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) await discover(root, target, found, depth + 1);
      else if (entry.isFile() && supported(entry.name)) found.push(target);
    }
  } catch {
    return found;
  }
  return found;
}

function definitions(): unknown[] {
  return [
    {
      name: "pwx_scan",
      description: "Scan a JavaScript or TypeScript Playwright test with deterministic PW-001 through PW-011 checks.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          maxDirectLocatorsInSpec: { type: "number", default: 3 },
          maxAllowedTimeoutMs: { type: "number", default: 10000 }
        }
      }
    },
    {
      name: "pwx_repair",
      description: "Apply assertion-preserving deterministic Playwright source repairs and return the verification scan.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          maxDirectLocatorsInSpec: { type: "number", default: 3 },
          maxAllowedTimeoutMs: { type: "number", default: 10000 }
        }
      }
    },
    {
      name: "pwx_scan_workspace",
      description: "Scan Playwright test files in a workspace.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          maxFiles: { type: "number", default: 30, minimum: 1, maximum: 200 }
        }
      }
    },
    {
      name: "pwx_diff_scans",
      description: "Compare two PLAYWRIGHT-X-RAY scan reports.",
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
  if (name === "pwx_scan") return scanPlaywright(String(args.filePath ?? ""), scanOptions(args));
  if (name === "pwx_repair") return repairPlaywright(String(args.filePath ?? ""), scanOptions(args));
  if (name === "pwx_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.PWX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(200, args.maxFiles)) : 30;
    const files = (await discover(root)).sort().slice(0, maxFiles);
    const results = await Promise.all(files.map((file) => scanPlaywright(file, scanOptions(args))));
    return { workspaceRoot: root, scannedCount: files.length, results };
  }
  if (name === "pwx_diff_scans") {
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
          serverInfo: { name: "playwright-xray", version: "0.1.0" }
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
          text: JSON.stringify({ code: "PWX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) })
        }]
      }
    });
  }
});

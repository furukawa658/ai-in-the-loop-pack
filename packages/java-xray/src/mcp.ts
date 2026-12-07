import { readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairJava } from "./repair.js";
import { scanJava, type JavaScanOptions } from "./scanner.js";

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const RULES: Record<string, { title: string; rationale: string; remediation: string }> = {
  "JAVA-001": { title: "Resource leak", rationale: "An AutoCloseable resource can remain open when an exceptional path skips explicit close().", remediation: "Use try-with-resources or prove that ownership is transferred explicitly." },
  "JAVA-002": { title: "Lost exception context", rationale: "Empty catch blocks, printStackTrace, and wrappers without a cause erase diagnostic context.", remediation: "Log with context or rethrow with the original exception as cause." },
  "JAVA-003": { title: "Transaction and N+1 trap", rationale: "Spring proxy interception is bypassed by non-public or self-invoked methods, and repository calls in loops can multiply queries.", remediation: "Keep transaction boundaries on public bean entry points and batch repository access." },
  "JAVA-004": { title: "Singleton state pollution", rationale: "Mutable fields in singleton beans can be shared across concurrent requests, and SimpleDateFormat is not thread-safe.", remediation: "Keep beans stateless and use DateTimeFormatter." },
  "JAVA-005": { title: "Optional misuse", rationale: "Optional fields, parameters, and unchecked get() calls can fail at serialization or invocation boundaries.", remediation: "Use explicit nullable boundaries and orElseThrow or map/orElse chains." },
  "JAVA-006": { title: "SQL injection and entity data exposure", rationale: "Dynamic query text and broad generated toString methods can expose data or recurse through entity graphs.", remediation: "Use bound query parameters and exclude sensitive or relation fields from toString()." },
  "JAVA-007": { title: "Layer or package drift", rationale: "Reverse dependencies, direct repository access from controllers, exposed entities, and cyclic packages reduce isolation.", remediation: "Route dependencies inward through services or ports and split cycles into shared lower-level contracts." }
};

function send(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function options(args: Record<string, unknown>): JavaScanOptions {
  return {
    maxBytes: typeof args.maxBytes === "number" ? args.maxBytes : undefined,
    maxFiles: typeof args.maxFiles === "number" ? args.maxFiles : undefined
  };
}

function definitions(): unknown[] {
  return [
    { name: "javax_scan", description: "Scan one Java file or a Java source directory with JAVA-001 through JAVA-007.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, maxBytes: { type: "number" }, maxFiles: { type: "number" } } } },
    { name: "javax_repair", description: "Apply bounded safe Java source repairs, rescan, and return whether rollback was required.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" } } } },
    { name: "javax_scan_workspace", description: "Recursively scan Java files in a workspace and detect cross-file architecture drift.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxBytes: { type: "number" }, maxFiles: { type: "number", default: 200, minimum: 1, maximum: 500 } } } },
    { name: "javax_diff_scans", description: "Compare two JAVA-X-RAY scan reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } },
    { name: "javax_explain_rule", description: "Explain a JAVA-X-RAY rule and minimum remediation.", inputSchema: { type: "object", required: ["ruleId"], properties: { ruleId: { type: "string" } } } }
  ];
}

async function readReport(filePath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(filePath), "utf8")) as ScanResult;
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "javax_scan") return scanJava(String(args.filePath ?? ""), options(args));
  if (name === "javax_repair") return repairJava(String(args.filePath ?? ""));
  if (name === "javax_scan_workspace") {
    return scanJava(String(args.workspaceRoot ?? process.env.JAVAX_WORKSPACE_ROOT ?? process.cwd()), options(args));
  }
  if (name === "javax_diff_scans") {
    return diffScanResults(
      await readReport(String(args.baseReportPath ?? "")),
      await readReport(String(args.targetReportPath ?? ""))
    );
  }
  if (name === "javax_explain_rule") {
    const ruleId = String(args.ruleId ?? "").toUpperCase();
    const explanation = RULES[ruleId];
    if (!explanation) throw new Error(`Unknown JAVA-X-RAY rule: ${ruleId}`);
    return { ruleId, ...explanation };
  }
  throw new Error(`Unknown tool: ${name}`);
}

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
      send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "java-xray", version: "0.1.0" } } });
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
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "JAVAX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

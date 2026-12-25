import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { compareWorkflows, fixDrift, restoreDriftFix } from "./drift.js";
import { scanWorkflow } from "./scanner.js";

interface Request { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
interface RuleExplanation { ruleId: string; title: string; rationale: string; remediation: string; cwe?: string }
const RULES: Record<string, RuleExplanation> = {
  "PIPEX-SEC-001": { ruleId: "PIPEX-SEC-001", title: "Script injection", rationale: "Untrusted event data is interpolated directly into a shell command and can become executable syntax.", remediation: "Pass the expression through step.env and quote the environment variable in the shell.", cwe: "CWE-78" },
  "PIPEX-SEC-002": { ruleId: "PIPEX-SEC-002", title: "Untrusted pull request checkout", rationale: "pull_request_target runs with base-repository privileges while the checked-out head can contain attacker-controlled code.", remediation: "Do not checkout or execute the pull request head from a pull_request_target workflow.", cwe: "CWE-829" },
  "PIPEX-SEC-003": { ruleId: "PIPEX-SEC-003", title: "Broad secret inheritance", rationale: "An external reusable workflow receives every available secret through secrets: inherit.", remediation: "Pass only required secrets explicitly by name.", cwe: "CWE-200" },
  "PIPEX-SEC-004": { ruleId: "PIPEX-SEC-004", title: "Self-hosted runner exposure", rationale: "Externally triggerable workflows can execute untrusted input on a persistent runner.", remediation: "Use GitHub-hosted runners or isolate self-hosted runners from untrusted pull requests.", cwe: "CWE-284" },
  "PIPEX-SEC-005": { ruleId: "PIPEX-SEC-005", title: "Secret expression interpolation", rationale: "A secret expression is interpolated directly into shell command text.", remediation: "Bind the secret through step.env and reference the quoted environment variable.", cwe: "CWE-200" },
  "PIPEX-OPS-001": { ruleId: "PIPEX-OPS-001", title: "Deprecated runtime", rationale: "The runner image or action major is end-of-life or no longer receives current security updates.", remediation: "Upgrade to a supported runner and action major." }
};
function send(value: unknown): void { process.stdout.write(`${JSON.stringify(value)}\n`); }
async function workflows(root: string): Promise<string[]> {
  const output: string[] = [];
  const workflowRoot = path.join(root, ".github", "workflows");
  try {
    for (const entry of await readdir(workflowRoot, { withFileTypes: true })) {
      if (entry.isFile() && [".yml", ".yaml"].includes(path.extname(entry.name).toLowerCase())) output.push(path.join(workflowRoot, entry.name));
    }
  } catch { return output; }
  return output.sort();
}
function definitions(): unknown[] {
  return [
    { name: "pipex_scan", description: "Scan a GitHub Actions workflow without network access.", inputSchema: { type: "object", required: ["filePath"], properties: { filePath: { type: "string" }, workspaceRoot: { type: "string" } } } },
    { name: "pipex_scan_workspace", description: "Scan .github/workflows definitions in a workspace.", inputSchema: { type: "object", properties: { workspaceRoot: { type: "string" }, maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 } } } },
    { name: "pipex_diff_scans", description: "Compare two PIPE-X-RAY reports.", inputSchema: { type: "object", required: ["baseReportPath", "targetReportPath"], properties: { baseReportPath: { type: "string" }, targetReportPath: { type: "string" } } } },
    { name: "pipex_explain_rule", description: "Explain a PIPE-X-RAY rule and its minimum remediation.", inputSchema: { type: "object", required: ["ruleId"], properties: { ruleId: { type: "string" } } } },
    { name: "pipex_trace_dependency", description: "Return only the upstream and downstream jobs related to a target job.", inputSchema: { type: "object", required: ["filePath", "jobId"], properties: { filePath: { type: "string" }, workspaceRoot: { type: "string" }, jobId: { type: "string" }, direction: { type: "string", enum: ["upstream", "downstream", "both"], default: "both" } } } },
    { name: "pipex_compare_workflows", description: "List setting drift across sibling workflows in .github/workflows against a majority or file baseline. Read-only.", inputSchema: { type: "object", properties: groupProperties() } },
    { name: "pipex_fix_drift", description: "Plan or apply a batch fix that aligns only the listed settingKeys to the baseline. Edits single scalar values in place, never touches ${{ }} expressions, secrets, runs-on, or permissions, rescans the whole group, and rolls back on regression.", inputSchema: { type: "object", required: ["settings"], properties: { ...groupProperties(), settings: { type: "array", items: { type: "string" }, minItems: 1, description: "settingKey values from pipex_compare_workflows that may be changed." }, apply: { type: "boolean", default: false, description: "false returns the plan without writing." }, expectedPlanId: { type: "string", description: "planId of the reviewed plan. Required when apply is true." } } } },
    { name: "pipex_restore_drift_fix", description: "Restore the workflows changed by an applied pipex_fix_drift snapshot to their original bytes.", inputSchema: { type: "object", required: ["snapshotId"], properties: { workspaceRoot: { type: "string" }, snapshotId: { type: "string" } } } }
  ];
}
function groupProperties(): Record<string, unknown> {
  return {
    workspaceRoot: { type: "string" },
    files: { type: "array", items: { type: "string" }, description: "Workflow paths relative to workspaceRoot. Takes precedence over pattern." },
    pattern: { type: "string", description: "File name pattern with * wildcards, for example publish-*.yml. Defaults to every workflow." },
    baselinePath: { type: "string", description: "Workflow used as the baseline. Defaults to the majority value." }
  };
}
function groupOptions(args: Record<string, unknown>): { workspaceRoot: string; files?: string[]; pattern?: string; baselinePath?: string } {
  return {
    workspaceRoot: String(args.workspaceRoot ?? process.env.PIPEX_WORKSPACE_ROOT ?? process.cwd()),
    files: Array.isArray(args.files) ? args.files.map(String) : undefined,
    pattern: typeof args.pattern === "string" && args.pattern ? args.pattern : undefined,
    baselinePath: typeof args.baselinePath === "string" && args.baselinePath ? args.baselinePath : undefined
  };
}
async function readReport(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "pipex_scan") {
    const filePath = String(args.filePath ?? "");
    if (!filePath) throw new Error("filePath is required.");
    return scanWorkflow(filePath, { workspaceRoot: args.workspaceRoot ? String(args.workspaceRoot) : undefined });
  }
  if (name === "pipex_scan_workspace") {
    const root = path.resolve(String(args.workspaceRoot ?? process.env.PIPEX_WORKSPACE_ROOT ?? process.cwd()));
    const maxFiles = typeof args.maxFiles === "number" ? Math.max(1, Math.min(100, args.maxFiles)) : 20;
    const files = await workflows(root);
    const results: ScanResult[] = [];
    for (const file of files.slice(0, maxFiles)) results.push(await scanWorkflow(file, { workspaceRoot: root }));
    return { workspaceRoot: root, discoveredCount: files.length, scannedCount: results.length, results };
  }
  if (name === "pipex_diff_scans") {
    const base = String(args.baseReportPath ?? "");
    const target = String(args.targetReportPath ?? "");
    if (!base || !target) throw new Error("baseReportPath and targetReportPath are required.");
    return diffScanResults(await readReport(base), await readReport(target));
  }
  if (name === "pipex_explain_rule") {
    const ruleId = String(args.ruleId ?? "").toUpperCase();
    const rule = RULES[ruleId];
    if (!rule) throw new Error(`Unknown PIPE-X-RAY rule: ${ruleId}`);
    return rule;
  }
  if (name === "pipex_trace_dependency") {
    const filePath = String(args.filePath ?? "");
    const jobId = String(args.jobId ?? "").replace(/^job-/, "");
    if (!filePath || !jobId) throw new Error("filePath and jobId are required.");
    const result = await scanWorkflow(filePath, { workspaceRoot: args.workspaceRoot ? String(args.workspaceRoot) : undefined });
    const graph = new Map<string, { needs: string[]; outputs: unknown; unitIndex: number }>();
    for (const unit of result.units) {
      const shape = unit.shapes[0];
      if (!shape) continue;
      let needs: string[] = [];
      let outputs: unknown = {};
      try { needs = JSON.parse(String(shape.metrics?.needs ?? "[]")) as string[]; } catch { needs = []; }
      try { outputs = JSON.parse(String(shape.metrics?.outputs ?? "{}")); } catch { outputs = {}; }
      graph.set(shape.id.replace(/^job-/, ""), { needs, outputs, unitIndex: unit.index });
    }
    if (!graph.has(jobId)) throw new Error(`Unknown job: ${jobId}`);
    const direction = String(args.direction ?? "both");
    const upstream = new Set<string>();
    const downstream = new Set<string>();
    const visitUpstream = (current: string): void => {
      for (const dependency of graph.get(current)?.needs ?? []) {
        if (dependency === jobId || upstream.has(dependency)) continue;
        upstream.add(dependency);
        visitUpstream(dependency);
      }
    };
    const visitDownstream = (current: string): void => {
      for (const [candidate, value] of graph) {
        if (candidate === jobId || !value.needs.includes(current) || downstream.has(candidate)) continue;
        downstream.add(candidate);
        visitDownstream(candidate);
      }
    };
    if (direction === "upstream" || direction === "both") visitUpstream(jobId);
    if (direction === "downstream" || direction === "both") visitDownstream(jobId);
    const selected = [jobId, ...upstream, ...downstream];
    return {
      target: { jobId, outputs: graph.get(jobId)?.outputs },
      upstream: [...upstream],
      downstream: [...downstream],
      jobs: selected.map((id) => ({ id, ...graph.get(id) }))
    };
  }
  if (name === "pipex_compare_workflows") return compareWorkflows(groupOptions(args));
  if (name === "pipex_fix_drift") {
    return fixDrift({
      ...groupOptions(args),
      settings: Array.isArray(args.settings) ? args.settings.map(String) : [],
      apply: args.apply === true,
      expectedPlanId: typeof args.expectedPlanId === "string" ? args.expectedPlanId : undefined
    });
  }
  if (name === "pipex_restore_drift_fix") {
    return restoreDriftFix({ workspaceRoot: groupOptions(args).workspaceRoot, snapshotId: String(args.snapshotId ?? "") });
  }
  throw new Error(`Unknown tool: ${name}`);
}
process.stdin.setEncoding("utf8");
readline.createInterface({ input: process.stdin, terminal: false }).on("line", async (line) => {
  if (!line.trim()) return;
  let request: Request;
  try { request = JSON.parse(line) as Request; } catch { return; }
  if (request.id === undefined || request.id === null) return;
  try {
    if (request.method === "initialize") { send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "pipe-xray", version: "0.3.0" } } }); return; }
    if (request.method === "tools/list") { send({ jsonrpc: "2.0", id: request.id, result: { tools: definitions() } }); return; }
    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await call(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
      send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({ jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "PIPEX_TOOL_ERROR", message: error instanceof Error ? error.message : String(error) }) }] } });
  }
});

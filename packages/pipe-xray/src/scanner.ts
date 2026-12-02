import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import type { ArtifactShape, ArtifactUnit, EvidenceValue, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface WorkflowScanOptions {
  workspaceRoot?: string;
  maxBytes?: number;
}

type YamlMap = Record<string, unknown>;

interface NormalizedJob {
  id: string;
  name: string;
  needs: string[];
  uses?: string;
  steps: Array<Record<string, unknown>>;
  shapeIds: string[];
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function object(value: unknown): YamlMap | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as YamlMap : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function strings(value: unknown): string[] {
  return list(value).map((item) => String(item));
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value ?? "");
  }
}

function isActionPinned(uses: string): boolean {
  if (uses.startsWith("./") || uses.startsWith("docker://")) return true;
  const version = uses.split("@")[1] ?? "";
  return /^[0-9a-f]{40}$/i.test(version);
}

function localUseTarget(workflowPath: string, workspaceRoot: string, uses: string): string {
  if (!uses.startsWith("./")) return "";
  const relative = uses.slice(2).split("@")[0] ?? "";
  return path.resolve(workspaceRoot || path.dirname(path.dirname(workflowPath)), relative);
}

function makeAnomaly(
  sequence: { value: number },
  unitIndex: number,
  code: string,
  severity: "error" | "warning",
  targetIds: string[],
  message: string,
  evidence: Record<string, EvidenceValue>
): XrayAnomaly {
  return {
    id: `pipe-${code.toLowerCase()}-${++sequence.value}`,
    code,
    severity,
    unitIndex,
    targetIds,
    message,
    evidence
  };
}

function cycleComponents(jobs: NormalizedJob[]): string[][] {
  const graph = new Map(jobs.map((job) => [job.id, job.needs.filter((need) => jobs.some((candidate) => candidate.id === need))]));
  const output: string[][] = [];
  const visited = new Set<string>();
  const active: string[] = [];
  const activeAt = new Map<string, number>();
  const reported = new Set<string>();
  const visit = (node: string): void => {
    if (visited.has(node)) return;
    activeAt.set(node, active.length);
    active.push(node);
    for (const dependency of graph.get(node) ?? []) {
      const cycleStart = activeAt.get(dependency);
      if (cycleStart !== undefined) {
        const cycle = active.slice(cycleStart);
        const key = [...cycle].sort().join("|");
        if (!reported.has(key)) {
          reported.add(key);
          output.push([...cycle, dependency]);
        }
      } else {
        visit(dependency);
      }
    }
    active.pop();
    activeAt.delete(node);
    visited.add(node);
  };
  for (const job of graph.keys()) visit(job);
  return output;
}

export async function scanWorkflow(workflowPath: string, options: WorkflowScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(workflowPath);
  const bytes = await readFile(resolvedPath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (bytes.byteLength > maxBytes) throw new Error(`Workflow size ${bytes.byteLength} exceeds the ${maxBytes}-byte size limit.`);
  const document = parseDocument(bytes.toString("utf8"), { uniqueKeys: true, prettyErrors: true });
  if (document.errors.length > 0) throw new Error(`Invalid YAML: ${document.errors[0]?.message ?? "unknown parser error"}`);
  const root = object(document.toJS({ maxAliasCount: 100 }));
  if (!root || !object(root.jobs)) throw new Error("Invalid GitHub Actions workflow: jobs mapping is required.");

  const jobsRoot = object(root.jobs)!;
  const jobs: NormalizedJob[] = [];
  const units: ArtifactUnit[] = [];
  for (const [jobId, value] of Object.entries(jobsRoot)) {
    const definition = object(value);
    if (!definition) continue;
    const index = jobs.length + 1;
    const steps = list(definition.steps).map((step) => object(step)).filter((step): step is Record<string, unknown> => Boolean(step));
    const jobShape: ArtifactShape = {
      id: `job-${jobId}`,
      name: String(definition.name ?? jobId),
      kind: "other",
      unitIndex: index,
      box: { x: 0, y: 0, w: 0, h: 0 },
      text: String(definition.uses ?? ""),
      metrics: {
        type: "job",
        needs: json(strings(definition.needs)),
        environment: typeof definition.environment === "string" ? definition.environment : json(definition.environment),
        outputs: json(definition.outputs),
        matrix: json(object(definition.strategy)?.matrix),
        timeoutMinutes: typeof definition["timeout-minutes"] === "number" ? definition["timeout-minutes"] : ""
      }
    };
    const shapes: ArtifactShape[] = [jobShape];
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex]!;
      shapes.push({
        id: `job-${jobId}-step-${stepIndex + 1}`,
        name: String(step.name ?? step.id ?? `Step ${stepIndex + 1}`),
        kind: "other",
        unitIndex: index,
        box: { x: 0, y: 0, w: 0, h: 0 },
        text: String(step.uses ?? step.run ?? ""),
        metrics: {
          type: "step",
          step: stepIndex + 1,
          id: String(step.id ?? ""),
          uses: String(step.uses ?? ""),
          timeoutMinutes: typeof step["timeout-minutes"] === "number" ? step["timeout-minutes"] : "",
          environment: json(step.env)
        }
      });
    }
    jobs.push({
      id: jobId,
      name: String(definition.name ?? jobId),
      needs: strings(definition.needs),
      uses: typeof definition.uses === "string" ? definition.uses : undefined,
      steps,
      shapeIds: shapes.map((shape) => shape.id)
    });
    units.push({
      index,
      name: String(definition.name ?? jobId),
      hidden: false,
      sourcePath: path.relative(options.workspaceRoot ?? process.cwd(), resolvedPath) || path.basename(resolvedPath),
      shapes
    });
  }

  const anomalies: XrayAnomaly[] = [];
  const sequence = { value: 0 };
  const jobNames = new Set(jobs.map((job) => job.id));
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index]!;
    const unitIndex = index + 1;
    const definition = object(jobsRoot[job.id])!;
    for (const need of job.needs) {
      if (!jobNames.has(need)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "INVALID_NEEDS", "error", [`job-${job.id}`], `Job ${job.id} needs undefined job ${need}.`, { job: job.id, need }));
      }
    }
    const timeout = definition["timeout-minutes"];
    if (typeof timeout !== "number" && !job.uses) {
      anomalies.push(makeAnomaly(sequence, unitIndex, "TIMEOUT_MISSING", "warning", [`job-${job.id}`], `Job ${job.id} does not define timeout-minutes.`, { job: job.id }));
    }
    if (job.uses?.startsWith("./")) {
      const target = localUseTarget(resolvedPath, workspaceRoot, job.uses);
      if (!existsSync(target)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "BROKEN_LOCAL_PATH", "error", [`job-${job.id}`], `Reusable workflow path ${job.uses} does not exist.`, { job: job.id, uses: job.uses, target }));
      }
    }
    for (let stepIndex = 0; stepIndex < job.steps.length; stepIndex += 1) {
      const step = job.steps[stepIndex]!;
      const uses = typeof step.uses === "string" ? step.uses : "";
      const targetId = `job-${job.id}-step-${stepIndex + 1}`;
      if (uses && !isActionPinned(uses)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "UNPINNED_ACTION", "warning", [targetId], `${uses} is not pinned to a 40-character commit SHA.`, { job: job.id, step: stepIndex + 1, uses }));
      }
      if (uses.startsWith("./")) {
        const target = localUseTarget(resolvedPath, workspaceRoot, uses);
        if (!existsSync(target)) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "BROKEN_LOCAL_PATH", "error", [targetId], `Local action or workflow path ${uses} does not exist.`, { job: job.id, step: stepIndex + 1, uses, target }));
        }
      }
      if (/^actions\/cache@/i.test(uses)) {
        const withMap = object(step.with);
        const cacheKey = typeof withMap?.key === "string" ? withMap.key : "";
        if (!cacheKey) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "CACHE_KEY_MISSING", "warning", [targetId], "Cache action does not define a cache key.", { job: job.id, step: stepIndex + 1 }));
        } else if (!cacheKey.includes("hashFiles(")) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "CACHE_KEY_DRIFT", "warning", [targetId], "Cache key is not derived from a dependency lock file.", { job: job.id, step: stepIndex + 1, key: cacheKey }));
        }
      }
    }
  }

  const workflowPermissions = root.permissions;
  if (workflowPermissions === "write-all") {
    anomalies.push(makeAnomaly(sequence, 1, "OVERBROAD_PERMISSIONS", "error", jobs[0]?.shapeIds.slice(0, 1) ?? [], "Workflow permissions are write-all.", { scope: "workflow", permissions: "write-all" }));
  }
  for (let index = 0; index < jobs.length; index += 1) {
    const definition = object(jobsRoot[jobs[index]!.id])!;
    if (definition.permissions === "write-all") {
      anomalies.push(makeAnomaly(sequence, index + 1, "OVERBROAD_PERMISSIONS", "error", [`job-${jobs[index]!.id}`], `Job ${jobs[index]!.id} permissions are write-all.`, { scope: "job", job: jobs[index]!.id, permissions: "write-all" }));
    }
  }
  for (const cycle of cycleComponents(jobs)) {
    const first = cycle[0];
    const unitIndex = Math.max(1, jobs.findIndex((job) => job.id === first) + 1);
    anomalies.push(makeAnomaly(sequence, unitIndex, "WORKFLOW_CYCLE", "error", cycle.filter((item, position) => position < cycle.length - 1).map((item) => `job-${item}`), `Workflow needs graph contains a cycle: ${cycle.join(" -> ")}.`, { jobs: cycle }));
  }

  const errorCount = anomalies.filter((anomaly) => anomaly.severity === "error").length;
  const warningCount = anomalies.filter((anomaly) => anomaly.severity === "warning").length;
  return {
    schemaVersion: "1.0.0",
    scanId: `pipex-${randomUUID()}`,
    domain: "pipe-xray",
    provider: "github-actions",
    targetPath: resolvedPath,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: jobs.length, errorCount, warningCount, infoCount: 0 },
    units,
    anomalies
  };
}

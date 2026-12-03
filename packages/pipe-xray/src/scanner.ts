import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { LineCounter, parseDocument } from "yaml";
import type { ArtifactShape, ArtifactUnit, EvidenceValue, ScanResult, SourceLocation, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface WorkflowScanOptions {
  workspaceRoot?: string;
  maxBytes?: number;
}

type YamlMap = Record<string, unknown>;

interface NormalizedStep {
  definition: Record<string, unknown>;
  startLine: number;
  fieldLocations: Record<string, SourceLocation>;
}

interface NormalizedJob {
  id: string;
  name: string;
  needs: string[];
  uses?: string;
  runsOn: string[];
  steps: NormalizedStep[];
  startLine: number;
  shapeIds: string[];
}

interface RuleContext {
  sequence: { value: number };
  unitIndex: number;
  targetIds: string[];
  location?: SourceLocation;
  remediationHint?: string;
  remediation?: { strategy: string; targetField: string; exampleSnippet?: string };
  cwe?: string;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const UNTRUSTED_CONTEXTS = [
  "github.event.issue.title",
  "github.event.issue.body",
  "github.event.pull_request.title",
  "github.event.pull_request.body",
  "github.event.pull_request.head.ref",
  "github.event.pull_request.head.label",
  "github.event.pull_request.head.repo.default_branch",
  "github.event.comment.body",
  "github.event.review.body",
  "github.event.review_comment.body",
  "github.event.discussion.title",
  "github.event.discussion.body",
  "github.event.workflow_run.head_branch",
  "github.event.workflow_run.head_commit.message",
  "github.event.head_commit.message",
  "github.event.head_commit.author.name",
  "github.head_ref"
];

const DEPRECATED_RUNNERS = new Set([
  "ubuntu-18.04",
  "ubuntu-20.04",
  "macos-10.15",
  "macos-11",
  "macos-12",
  "windows-2016",
  "windows-2019"
]);

const DEPRECATED_ACTION_VERSIONS = new Map([
  ["actions/checkout", 3],
  ["actions/setup-node", 3],
  ["actions/setup-python", 4],
  ["actions/cache", 3],
  ["actions/upload-artifact", 3],
  ["actions/download-artifact", 3]
]);

const KNOWN_RULE_CODES = new Set([
  "INVALID_NEEDS",
  "WORKFLOW_CYCLE",
  "UNPINNED_ACTION",
  "OVERBROAD_PERMISSIONS",
  "BROKEN_LOCAL_PATH",
  "CACHE_KEY_MISSING",
  "CACHE_KEY_DRIFT",
  "TIMEOUT_MISSING",
  "PIPEX-SEC-001",
  "PIPEX-SEC-002",
  "PIPEX-SEC-003",
  "PIPEX-SEC-004",
  "PIPEX-SEC-005",
  "PIPEX-OPS-001"
]);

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
  return /^[0-9a-f]{40}$/.test(version);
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
  severity: "error" | "warning" | "info",
  targetIds: string[],
  message: string,
  evidence: Record<string, EvidenceValue>,
  details: Omit<RuleContext, "sequence" | "unitIndex" | "targetIds"> = {}
): XrayAnomaly {
  return {
    id: `pipe-${code.toLowerCase()}-${++sequence.value}`,
    code,
    severity,
    unitIndex,
    targetIds,
    message,
    evidence,
    ...details
  };
}

function nodeLocation(node: unknown, lineCounter: LineCounter): SourceLocation | undefined {
  const range = (node as { range?: [number, number, number?] } | null)?.range;
  if (!range) return undefined;
  const start = lineCounter.linePos(range[0]);
  const end = lineCounter.linePos(Math.max(range[0], range[1] - 1));
  return { line: start.line, column: start.col, endLine: end.line, endColumn: end.col + 1 };
}

function suppressionMap(source: string): Map<number, Set<string> | "all"> {
  const output = new Map<number, Set<string> | "all">();
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index]?.match(/#\s*pipexray-ignore(?:\s*:\s*([^#]+))?/i);
    if (!match) continue;
    const ignored = match[1]?.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean);
    const suppression = !ignored?.length ? "all" : new Set(ignored);
    output.set(index + 1, suppression);
    if (index + 2 <= lines.length) output.set(index + 2, suppression);
  }
  return output;
}

function isSuppressed(suppressions: Map<number, Set<string> | "all">, code: string, line?: number): boolean {
  if (!line) return false;
  const value = suppressions.get(line) ?? suppressions.get(line - 1);
  return value === "all" || Boolean(value?.has(code));
}

function triggerNames(value: unknown): string[] {
  const triggerValue = object(value);
  if (triggerValue) return Object.keys(triggerValue);
  return strings(value);
}

async function applyRuleConfiguration(anomalies: XrayAnomaly[], workspaceRoot: string): Promise<XrayAnomaly[]> {
  let configSource: string;
  try {
    configSource = await readFile(path.join(workspaceRoot, ".pipexray.yml"), "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return anomalies;
    throw error;
  }
  const configDocument = parseDocument(configSource, { uniqueKeys: true, prettyErrors: true });
  if (configDocument.errors.length > 0) throw new Error(`Invalid .pipexray.yml: ${configDocument.errors[0]?.message ?? "unknown parser error"}`);
  const rules = object(object(configDocument.toJS({ maxAliasCount: 100 }))?.rules);
  if (!rules) throw new Error("Invalid .pipexray.yml: rules mapping is required.");
  const unknownRules = Object.keys(rules).filter((code) => !KNOWN_RULE_CODES.has(code));
  if (unknownRules.length > 0) throw new Error(`Invalid .pipexray.yml: unknown rule code ${unknownRules.join(", ")}.`);
  return anomalies.flatMap((anomaly) => {
    const rule = rules[anomaly.code];
    if (rule === false) return [];
    const definition = object(rule);
    if (definition?.enabled === false) return [];
    const configuredSeverity = definition?.severity;
    if (configuredSeverity !== undefined && !["error", "warning", "info"].includes(String(configuredSeverity))) {
      throw new Error(`Invalid .pipexray.yml severity for ${anomaly.code}: ${String(configuredSeverity)}`);
    }
    return configuredSeverity
      ? [{ ...anomaly, severity: String(configuredSeverity) as XrayAnomaly["severity"] }]
      : [anomaly];
  });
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
  const source = bytes.toString("utf8");
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { uniqueKeys: true, prettyErrors: true, lineCounter });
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
    const steps: NormalizedStep[] = list(definition.steps)
      .map((step, stepIndex) => {
        const normalized = object(step);
        if (!normalized) return undefined;
        const stepNode = document.getIn(["jobs", jobId, "steps", stepIndex], true);
        const fieldLocations: Record<string, SourceLocation> = {};
        for (const field of ["run", "uses", "with"]) {
          const location = nodeLocation(document.getIn(["jobs", jobId, "steps", stepIndex, field], true), lineCounter);
          if (location) fieldLocations[field] = location;
        }
        return {
          definition: normalized,
          startLine: nodeLocation(stepNode, lineCounter)?.line ?? 1,
          fieldLocations
        };
      })
      .filter((step): step is NormalizedStep => Boolean(step));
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
      const step = steps[stepIndex]!.definition;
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
      runsOn: strings(definition["runs-on"]),
      startLine: nodeLocation(document.getIn(["jobs", jobId], true), lineCounter)?.line ?? 1,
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
  const suppressions = suppressionMap(source);
  const triggers = triggerNames(root.on);
  const externallyTriggered = triggers.some((trigger) => [
    "pull_request",
    "pull_request_target",
    "issue_comment",
    "issues",
    "fork"
  ].includes(trigger));
  const privilegedTrigger = triggers.includes("pull_request_target");
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index]!;
    const unitIndex = index + 1;
    const definition = object(jobsRoot[job.id])!;
    for (const need of job.needs) {
      if (!jobNames.has(need)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "INVALID_NEEDS", "error", [`job-${job.id}`], `Job ${job.id} needs undefined job ${need}.`, { job: job.id, need }, {
          location: nodeLocation(document.getIn(["jobs", job.id, "needs"], true), lineCounter),
          remediationHint: `Define job ${need} or remove it from needs.`
        }));
      }
    }
    const timeout = definition["timeout-minutes"];
    if (typeof timeout !== "number" && !job.uses) {
      anomalies.push(makeAnomaly(
        sequence,
        unitIndex,
        "TIMEOUT_MISSING",
        "warning",
        [`job-${job.id}`],
        `Job ${job.id} does not define timeout-minutes.`,
        { job: job.id },
        {
          location: nodeLocation(document.getIn(["jobs", job.id], true), lineCounter),
          remediationHint: "Add a timeout-minutes value to bound the job runtime.",
          remediation: { strategy: "add-timeout", targetField: "jobs.<job>.timeout-minutes", exampleSnippet: "timeout-minutes: 15" }
        }
      ));
    }
    if (job.uses?.startsWith("./")) {
      const target = localUseTarget(resolvedPath, workspaceRoot, job.uses);
      if (!existsSync(target)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "BROKEN_LOCAL_PATH", "error", [`job-${job.id}`], `Reusable workflow path ${job.uses} does not exist.`, { job: job.id, uses: job.uses, target }, {
          location: nodeLocation(document.getIn(["jobs", job.id, "uses"], true), lineCounter),
          remediationHint: "Create the referenced workflow or update the local path."
        }));
      }
    }
    if (job.uses && !job.uses.startsWith("./") && definition.secrets === "inherit" && !isSuppressed(suppressions, "PIPEX-SEC-003", job.startLine)) {
      anomalies.push(makeAnomaly(
        sequence,
        unitIndex,
        "PIPEX-SEC-003",
        "error",
        [`job-${job.id}`],
        `Job ${job.id} passes all secrets to the external reusable workflow ${job.uses}.`,
        { job: job.id, uses: job.uses, secrets: "inherit" },
        {
          location: nodeLocation(document.getIn(["jobs", job.id, "secrets"], true), lineCounter),
          remediationHint: "Pass only the secrets that the reusable workflow requires instead of using secrets: inherit.",
          remediation: { strategy: "explicit-secrets", targetField: "jobs.<job>.secrets", exampleSnippet: "secrets:\n  DEPLOY_TOKEN: ${{ secrets.DEPLOY_TOKEN }}" },
          cwe: "CWE-200"
        }
      ));
    }
    for (const runner of job.runsOn) {
      if (runner === "self-hosted" && !isSuppressed(suppressions, "PIPEX-SEC-004", job.startLine)) {
        anomalies.push(makeAnomaly(
          sequence,
          unitIndex,
          "PIPEX-SEC-004",
          externallyTriggered ? "warning" : "info",
          [`job-${job.id}`],
          `Job ${job.id} uses a self-hosted runner${externallyTriggered ? " for an externally triggerable workflow" : ""}.`,
          { job: job.id, runner, triggers },
          {
            location: nodeLocation(document.getIn(["jobs", job.id, "runs-on"], true), lineCounter),
            remediationHint: "Confirm runner isolation and use a GitHub-hosted runner when the workflow accepts external contributions.",
            remediation: { strategy: "isolate-runner", targetField: "jobs.<job>.runs-on" }
          }
        ));
      }
      if (DEPRECATED_RUNNERS.has(runner) && !isSuppressed(suppressions, "PIPEX-OPS-001", job.startLine)) {
        anomalies.push(makeAnomaly(
          sequence,
          unitIndex,
          "PIPEX-OPS-001",
          "warning",
          [`job-${job.id}`],
          `Job ${job.id} uses the deprecated runner image ${runner}.`,
          { job: job.id, runner },
          {
            location: nodeLocation(document.getIn(["jobs", job.id, "runs-on"], true), lineCounter),
            remediationHint: "Upgrade to a supported runner image.",
            remediation: { strategy: "upgrade-version", targetField: "jobs.<job>.runs-on" }
          }
        ));
      }
    }
    for (let stepIndex = 0; stepIndex < job.steps.length; stepIndex += 1) {
      const normalizedStep = job.steps[stepIndex]!;
      const step = normalizedStep.definition;
      const uses = typeof step.uses === "string" ? step.uses : "";
      const run = typeof step.run === "string" ? step.run : "";
      const targetId = `job-${job.id}-step-${stepIndex + 1}`;
      const actionMatch = uses.match(/^([^@]+)@v(\d+)/i);
      const actionVersionLimit = actionMatch ? DEPRECATED_ACTION_VERSIONS.get(actionMatch[1]!.toLowerCase()) : undefined;
      if (actionMatch && actionVersionLimit !== undefined && Number(actionMatch[2]) <= actionVersionLimit && !isSuppressed(suppressions, "PIPEX-OPS-001", normalizedStep.startLine)) {
        anomalies.push(makeAnomaly(
          sequence,
          unitIndex,
          "PIPEX-OPS-001",
          "warning",
          [targetId],
          `${uses} uses an obsolete major version of ${actionMatch[1]}.`,
          { job: job.id, step: stepIndex + 1, uses },
          {
            location: normalizedStep.fieldLocations.uses,
            remediationHint: `Upgrade ${actionMatch[1]} to a currently supported major version.`,
            remediation: { strategy: "upgrade-version", targetField: "steps.<step>.uses" }
          }
        ));
      }
      if (uses && !isActionPinned(uses)) {
        anomalies.push(makeAnomaly(sequence, unitIndex, "UNPINNED_ACTION", "warning", [targetId], `${uses} is not pinned to a 40-character commit SHA.`, { job: job.id, step: stepIndex + 1, uses }, {
          location: normalizedStep.fieldLocations.uses,
          remediationHint: "Replace the action tag or branch with a trusted 40-character commit SHA.",
          remediation: { strategy: "pin-action", targetField: "steps.<step>.uses" }
        }));
      }
      if (uses.startsWith("./")) {
        const target = localUseTarget(resolvedPath, workspaceRoot, uses);
        if (!existsSync(target)) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "BROKEN_LOCAL_PATH", "error", [targetId], `Local action or workflow path ${uses} does not exist.`, { job: job.id, step: stepIndex + 1, uses, target }, {
            location: normalizedStep.fieldLocations.uses,
            remediationHint: "Create the referenced local action or update the path."
          }));
        }
      }
      if (privilegedTrigger && /^actions\/checkout(?:@|$)/i.test(uses)) {
        const withMap = object(step.with);
        const checkoutRef = typeof withMap?.ref === "string" ? withMap.ref : "";
        const dangerousRef = /github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref|refs\/pull\/\$\{\{\s*github\.event\.(?:pull_request\.)?number\s*\}\}\/(?:head|merge)/i.test(checkoutRef);
        if (dangerousRef && !isSuppressed(suppressions, "PIPEX-SEC-002", normalizedStep.startLine)) {
          const executesCode = job.steps.slice(stepIndex + 1).some((candidate) => {
            const candidateDefinition = candidate.definition;
            return typeof candidateDefinition.run === "string" || String(candidateDefinition.uses ?? "").startsWith("./");
          });
          anomalies.push(makeAnomaly(
            sequence,
            unitIndex,
            "PIPEX-SEC-002",
            executesCode ? "error" : "warning",
            [targetId],
            `pull_request_target checks out untrusted pull request code with ref ${checkoutRef}.`,
            { job: job.id, step: stepIndex + 1, ref: checkoutRef, executesCode },
            {
              location: normalizedStep.fieldLocations.with ?? normalizedStep.fieldLocations.uses,
              remediationHint: "Do not check out and execute the pull request head from a pull_request_target workflow.",
              remediation: { strategy: "restrict-checkout-ref", targetField: "steps.<step>.with.ref", exampleSnippet: "ref: ${{ github.event.pull_request.base.sha }}" },
              cwe: "CWE-829"
            }
          ));
        }
      }
      if (run) {
        const expressions = [...run.matchAll(/\$\{\{\s*([^}]+?)\s*\}\}/g)].map((match) => match[1] ?? "");
        const taintedExpression = expressions.find((expression) => UNTRUSTED_CONTEXTS.some((context) => expression.includes(context)));
        if (taintedExpression && !isSuppressed(suppressions, "PIPEX-SEC-001", normalizedStep.startLine)) {
          anomalies.push(makeAnomaly(
            sequence,
            unitIndex,
            "PIPEX-SEC-001",
            "error",
            [targetId],
            `Untrusted expression '${taintedExpression}' is interpolated directly inside run.`,
            { job: job.id, step: stepIndex + 1, expression: taintedExpression },
            {
              location: normalizedStep.fieldLocations.run,
              remediationHint: `Bind '${taintedExpression}' to an environment variable in step.env and reference the quoted variable from the script.`,
              remediation: { strategy: "move-to-env", targetField: "steps.<step>.run", exampleSnippet: "env:\n  ISSUE_TITLE: ${{ github.event.issue.title }}\nrun: echo \"$ISSUE_TITLE\"" },
              cwe: "CWE-78"
            }
          ));
        }
        if (/\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}/.test(run) && !isSuppressed(suppressions, "PIPEX-SEC-005", normalizedStep.startLine)) {
          anomalies.push(makeAnomaly(
            sequence,
            unitIndex,
            "PIPEX-SEC-005",
            "warning",
            [targetId],
            "A secret expression is interpolated directly inside run.",
            { job: job.id, step: stepIndex + 1 },
            {
              location: normalizedStep.fieldLocations.run,
              remediationHint: "Bind the secret to an environment variable and reference the variable from run.",
              remediation: { strategy: "move-to-env", targetField: "steps.<step>.run", exampleSnippet: "env:\n  DEPLOY_TOKEN: ${{ secrets.DEPLOY_TOKEN }}" },
              cwe: "CWE-200"
            }
          ));
        }
      }
      if (/^actions\/cache@/i.test(uses)) {
        const withMap = object(step.with);
        const cacheKey = typeof withMap?.key === "string" ? withMap.key : "";
        if (!cacheKey) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "CACHE_KEY_MISSING", "warning", [targetId], "Cache action does not define a cache key.", { job: job.id, step: stepIndex + 1 }, {
            location: normalizedStep.fieldLocations.with ?? normalizedStep.fieldLocations.uses,
            remediationHint: "Add a key derived from the dependency lock file.",
            remediation: { strategy: "add-cache-key", targetField: "steps.<step>.with.key" }
          }));
        } else if (!cacheKey.includes("hashFiles(")) {
          anomalies.push(makeAnomaly(sequence, unitIndex, "CACHE_KEY_DRIFT", "warning", [targetId], "Cache key is not derived from a dependency lock file.", { job: job.id, step: stepIndex + 1, key: cacheKey }, {
            location: normalizedStep.fieldLocations.with ?? normalizedStep.fieldLocations.uses,
            remediationHint: "Derive the cache key from a dependency lock file with hashFiles(...).",
            remediation: { strategy: "bind-cache-key", targetField: "steps.<step>.with.key" }
          }));
        }
      }
    }
  }

  const workflowPermissions = root.permissions;
  if (workflowPermissions === "write-all") {
    anomalies.push(makeAnomaly(
      sequence,
      1,
      "OVERBROAD_PERMISSIONS",
      "error",
      jobs[0]?.shapeIds.slice(0, 1) ?? [],
      "Workflow permissions are write-all.",
      { scope: "workflow", permissions: "write-all" },
      {
        location: nodeLocation(document.getIn(["permissions"], true), lineCounter),
        remediationHint: "Replace write-all with only the permissions required by the workflow.",
        remediation: { strategy: "minimize-permissions", targetField: "permissions", exampleSnippet: "permissions:\n  contents: read" }
      }
    ));
  }
  for (let index = 0; index < jobs.length; index += 1) {
    const definition = object(jobsRoot[jobs[index]!.id])!;
    if (definition.permissions === "write-all") {
      anomalies.push(makeAnomaly(
        sequence,
        index + 1,
        "OVERBROAD_PERMISSIONS",
        "error",
        [`job-${jobs[index]!.id}`],
        `Job ${jobs[index]!.id} permissions are write-all.`,
        { scope: "job", job: jobs[index]!.id, permissions: "write-all" },
        {
          location: nodeLocation(document.getIn(["jobs", jobs[index]!.id, "permissions"], true), lineCounter),
          remediationHint: "Replace write-all with only the permissions required by this job.",
          remediation: { strategy: "minimize-permissions", targetField: "jobs.<job>.permissions", exampleSnippet: "permissions:\n  contents: read" }
        }
      ));
    }
  }
  for (const cycle of cycleComponents(jobs)) {
    const first = cycle[0];
    const unitIndex = Math.max(1, jobs.findIndex((job) => job.id === first) + 1);
    anomalies.push(makeAnomaly(sequence, unitIndex, "WORKFLOW_CYCLE", "error", cycle.filter((item, position) => position < cycle.length - 1).map((item) => `job-${item}`), `Workflow needs graph contains a cycle: ${cycle.join(" -> ")}.`, { jobs: cycle }, {
      location: first ? nodeLocation(document.getIn(["jobs", first, "needs"], true), lineCounter) : undefined,
      remediationHint: "Remove one dependency edge so the workflow needs graph is acyclic."
    }));
  }

  const unsuppressedAnomalies = anomalies.filter((anomaly) => !isSuppressed(suppressions, anomaly.code, anomaly.location?.line));
  const configuredAnomalies = await applyRuleConfiguration(unsuppressedAnomalies, workspaceRoot);
  const errorCount = configuredAnomalies.filter((anomaly) => anomaly.severity === "error").length;
  const warningCount = configuredAnomalies.filter((anomaly) => anomaly.severity === "warning").length;
  const infoCount = configuredAnomalies.filter((anomaly) => anomaly.severity === "info").length;
  return {
    schemaVersion: "1.0.0",
    scanId: `pipex-${randomUUID()}`,
    domain: "pipe-xray",
    provider: "github-actions",
    targetPath: resolvedPath,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: jobs.length, errorCount, warningCount, infoCount },
    units,
    anomalies: configuredAnomalies
  };
}

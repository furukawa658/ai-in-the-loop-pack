import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, LineCounter, parseDocument, Scalar, visit, type Document } from "yaml";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { scanWorkflow } from "./scanner.js";

export type SettingValue = string | number | boolean;
type YamlPath = (string | number)[];
type YamlMap = Record<string, unknown>;

export interface DriftOptions {
  workspaceRoot?: string;
  files?: string[];
  pattern?: string;
  baselinePath?: string;
  maxBytes?: number;
}

export interface DriftDeviation {
  file: string;
  kind: "different" | "missing" | "extra" | "non-scalar";
  current: SettingValue | null;
  line?: number;
  fixable: boolean;
  blockedBy?: string;
}

export interface DriftSetting {
  settingKey: string;
  baseline: SettingValue | null;
  baselineBasis: "majority" | "file" | "none";
  agreeing: number;
  holders: number;
  deviations: DriftDeviation[];
}

export interface DriftReport {
  schemaVersion: "1.0.0";
  domain: "pipe-xray";
  workspaceRoot: string;
  criteria: {
    selection: "files" | "pattern" | "all";
    pattern?: string;
    baseline: string;
    alignment: string;
    comparedFields: Record<string, string[]>;
    neverModified: string[];
  };
  groupHash: string;
  files: { path: string; hash: string }[];
  summary: { fileCount: number; driftSettingCount: number; deviationCount: number; fixableCount: number; blockedCount: number };
  settings: DriftSetting[];
}

export interface FixDriftOptions extends DriftOptions {
  settings: string[];
  apply?: boolean;
  expectedPlanId?: string;
}

interface CatalogEntry { anchor: string; field: string[]; protectedReason?: string }
interface Edit { start: number; end: number; text: string; line: number; path: YamlPath; value: SettingValue }
interface Model {
  file: string;
  relativePath: string;
  bytes: Buffer;
  source: string;
  hash: string;
  document: Document;
  lineCounter: LineCounter;
  js: YamlMap;
  anchors: Map<string, YamlPath>;
  settings: Map<string, SettingValue>;
  nonScalar: Map<string, string>;
  editBlock?: string;
}
interface Analysis { root: string; models: Model[]; report: DriftReport; edits: Map<string, Edit> }

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_GROUP_SIZE = 100;
const WORKFLOW_EXTENSIONS = new Set([".yml", ".yaml"]);
const ROOT_FIELDS = ["defaults.run.shell", "concurrency.cancel-in-progress"];
const JOB_FIELDS = ["timeout-minutes", "continue-on-error", "strategy.fail-fast", "strategy.max-parallel", "defaults.run.shell", "runs-on"];
const STEP_FIELDS = ["timeout-minutes", "continue-on-error", "shell"];
const SECRET_LIKE = /token|secret|pass|pwd|credential|key|auth|cert|dsn|connection|webhook|(?:^|[-_])pat(?:$|[-_])/i;
const REDACTED = "[redacted]";
const EXPRESSION = /\$\{\{[\s\S]*?\}\}/g;
const SNAPSHOT_ID = /^[0-9A-Za-z-]+$/;

const sha256 = (value: Buffer | string): string => createHash("sha256").update(value).digest("hex");
const samePath = (left: string, right: string): boolean => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
const hasExpression = (value: unknown): boolean => typeof value === "string" && value.includes("${{");
const editKey = (file: string, settingKey: string): string => `${file}\n${settingKey}`;

function object(value: unknown): YamlMap | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as YamlMap : undefined;
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function workflowDirectory(root: string): Promise<string> {
  let directory: string;
  try {
    directory = await realpath(path.join(root, ".github", "workflows"));
  } catch {
    throw new Error(`No .github/workflows directory exists under ${root}.`);
  }
  if (!inside(root, directory)) throw new Error(".github/workflows resolves outside the workspace.");
  return directory;
}

async function resolveWorkflowFile(root: string, directory: string, candidate: string): Promise<string> {
  const absolute = path.resolve(root, candidate);
  if (!WORKFLOW_EXTENSIONS.has(path.extname(absolute).toLowerCase())) throw new Error(`${candidate} is not a .yml or .yaml workflow.`);
  let resolved: string;
  try {
    resolved = await realpath(absolute);
  } catch {
    throw new Error(`Workflow ${candidate} does not exist.`);
  }
  if (!samePath(path.dirname(resolved), directory)) throw new Error(`${candidate} is not a workflow file directly under .github/workflows.`);
  return resolved;
}

async function resolveGroup(root: string, directory: string, options: DriftOptions): Promise<string[]> {
  let candidates: string[];
  if (options.files?.length) {
    candidates = options.files;
  } else {
    const pattern = options.pattern;
    if (pattern !== undefined && /[\\/]/.test(pattern)) throw new Error("pattern matches workflow file names only and must not contain a path separator.");
    const matcher = pattern
      ? new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i")
      : undefined;
    candidates = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && WORKFLOW_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) && (!matcher || matcher.test(entry.name)))
      .map((entry) => path.join(directory, entry.name));
  }
  const resolved = new Map<string, string>();
  for (const candidate of candidates) {
    const file = await resolveWorkflowFile(root, directory, candidate);
    resolved.set(process.platform === "win32" ? file.toLowerCase() : file, file);
  }
  const group = [...resolved.values()].sort((left, right) => path.basename(left).localeCompare(path.basename(right), "en"));
  if (group.length < 2) throw new Error(`Drift comparison needs at least 2 workflows; ${group.length} matched.`);
  if (group.length > MAX_GROUP_SIZE) throw new Error(`Drift comparison supports at most ${MAX_GROUP_SIZE} workflows; ${group.length} matched.`);
  return group;
}

function register(model: Model, catalog: Map<string, CatalogEntry>, anchor: string, field: string[], protectedReason?: string): void {
  let value: unknown = model.js;
  const yamlPath = [...model.anchors.get(anchor)!, ...field];
  for (const part of yamlPath) value = Array.isArray(value) ? value[part as number] : object(value)?.[String(part)];
  if (value === undefined) return;
  const key = anchor ? `${anchor}.${field.join(".")}` : field.join(".");
  if (!catalog.has(key)) catalog.set(key, { anchor, field, protectedReason });
  const node = model.document.getIn(yamlPath, true);
  const source = isScalar(node) && typeof node.source === "string" ? node.source : undefined;
  // A number is comparable only when its source text survives a round trip (rejects 3.10, 0x14, big integers, .nan).
  if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && String(value) === source)) model.settings.set(key, value);
  else model.nonScalar.set(key, source ?? JSON.stringify(value));
}

function registerPermissions(model: Model, catalog: Map<string, CatalogEntry>, anchor: string, holder: YamlMap): void {
  const permissions = object(holder.permissions);
  if (!permissions) register(model, catalog, anchor, ["permissions"], "permissions");
  else for (const scope of Object.keys(permissions)) register(model, catalog, anchor, ["permissions", scope], "permissions");
}

function collect(model: Model, catalog: Map<string, CatalogEntry>): void {
  model.anchors.set("", []);
  for (const field of ROOT_FIELDS) register(model, catalog, "", field.split("."));
  registerPermissions(model, catalog, "", model.js);
  for (const [jobId, jobValue] of Object.entries(object(model.js.jobs) ?? {})) {
    const job = object(jobValue);
    if (!job || !/^[A-Za-z0-9_-]+$/.test(jobId)) continue;
    const jobAnchor = `jobs.${jobId}`;
    model.anchors.set(jobAnchor, ["jobs", jobId]);
    for (const field of JOB_FIELDS) register(model, catalog, jobAnchor, field.split("."), field === "runs-on" ? "runner" : undefined);
    registerPermissions(model, catalog, jobAnchor, job);
    const seen = new Map<string, number>();
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = object(steps[index]);
      if (!step) continue;
      const uses = typeof step.uses === "string" ? step.uses : "";
      const external = uses !== "" && !uses.startsWith("./") && !uses.startsWith("docker://") && uses.includes("@");
      const label = uses ? (external ? uses.split("@")[0]! : uses)
        : typeof step.id === "string" ? `id:${step.id}`
          : typeof step.name === "string" ? `name:${step.name}` : "";
      // Labels that could collide with the settingKey syntax are not compared.
      if (!label || /[\[\]]|#\d+$/.test(label)) continue;
      const occurrence = (seen.get(label) ?? 0) + 1;
      seen.set(label, occurrence);
      const stepAnchor = `${jobAnchor}.steps[${label}${occurrence > 1 ? `#${occurrence}` : ""}]`;
      model.anchors.set(stepAnchor, ["jobs", jobId, "steps", index]);
      for (const field of STEP_FIELDS) register(model, catalog, stepAnchor, [field]);
      if (external) register(model, catalog, stepAnchor, ["uses"]);
      for (const input of Object.keys(object(step.with) ?? {})) {
        if (/[\[\]]/.test(input)) continue;
        register(model, catalog, stepAnchor, ["with", input], SECRET_LIKE.test(input) ? "secret" : undefined);
      }
    }
  }
}

async function loadModel(file: string, root: string, maxBytes: number, catalog: Map<string, CatalogEntry>): Promise<Model> {
  const bytes = await readFile(file);
  const relativePath = path.relative(root, file).replaceAll(path.sep, "/");
  if (bytes.byteLength > maxBytes) throw new Error(`${relativePath}: workflow size ${bytes.byteLength} exceeds the ${maxBytes}-byte size limit.`);
  const source = bytes.toString("utf8");
  if (!Buffer.from(source, "utf8").equals(bytes)) throw new Error(`${relativePath}: the workflow is not valid UTF-8.`);
  const lineCounter = new LineCounter();
  // prettyErrors is off so that a parser message never quotes a source line that may hold a secret.
  const document = parseDocument(source, { uniqueKeys: true, prettyErrors: false, lineCounter });
  if (document.errors.length > 0) throw new Error(`${relativePath}: invalid YAML (${document.errors[0]?.code ?? "parser error"}).`);
  const js = object(document.toJS({ maxAliasCount: 100 }));
  if (!js || !object(js.jobs)) throw new Error(`${relativePath}: jobs mapping is required.`);
  const model: Model = { file, relativePath, bytes, source, hash: sha256(bytes), document, lineCounter, js, anchors: new Map(), settings: new Map(), nonScalar: new Map() };
  // Edits are refused when an alias shares one node between paths, because one edit would change several values.
  visit(document, { Alias: () => { model.editBlock = "yaml-alias"; return visit.BREAK; } });
  collect(model, catalog);
  return model;
}

function parsesAs(text: string, value: string): boolean {
  const document = parseDocument(text);
  return document.errors.length === 0 && document.toJS() === value;
}

function renderScalar(value: SettingValue, style?: Scalar.Type): string | undefined {
  if (typeof value !== "string") return String(value);
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (style === Scalar.QUOTE_DOUBLE) return JSON.stringify(value);
  if (style !== Scalar.QUOTE_SINGLE && value !== "" && parsesAs(value, value)) return value;
  return `'${value.replaceAll("'", "''")}'`;
}

function isInlineScalar(model: Model, node: unknown): node is Scalar & { range: [number, number, number] } {
  if (!isScalar(node) || !node.range || node.anchor || node.tag) return false;
  if (node.type !== Scalar.PLAIN && node.type !== Scalar.QUOTE_SINGLE && node.type !== Scalar.QUOTE_DOUBLE) return false;
  return !/[\r\n]/.test(model.source.slice(node.range[0], node.range[1]));
}

function planReplace(model: Model, yamlPath: YamlPath, value: SettingValue): Edit | string {
  const node = model.document.getIn(yamlPath, true);
  if (!isInlineScalar(model, node)) return "unsupported-yaml-shape";
  const text = renderScalar(value, node.type as Scalar.Type);
  if (text === undefined) return "unsupported-value";
  return { start: node.range[0], end: node.range[1], text, line: model.lineCounter.linePos(node.range[0]).line, path: yamlPath, value };
}

// Inserts after the last single-line scalar pair of the existing parent block mapping.
function planInsert(model: Model, yamlPath: YamlPath, value: SettingValue): Edit | string {
  const key = String(yamlPath[yamlPath.length - 1]);
  const parent = model.document.getIn(yamlPath.slice(0, -1), true);
  if (!isMap(parent)) return "missing-parent";
  if (parent.flow || !/^[A-Za-z0-9_-]+$/.test(key)) return "unsupported-yaml-shape";
  const text = renderScalar(value);
  if (text === undefined) return "unsupported-value";
  for (const pair of [...parent.items].reverse()) {
    const pairKey = pair.key as { range?: [number, number, number] } | null;
    if (!isScalar(pairKey) || !pairKey.range || !isInlineScalar(model, pair.value)) continue;
    const keyPosition = model.lineCounter.linePos(pairKey.range[0]);
    if (keyPosition.line !== model.lineCounter.linePos(pair.value.range[1]).line) continue;
    const indent = " ".repeat(keyPosition.col - 1);
    const eol = model.source.includes("\r\n") ? "\r\n" : "\n";
    const lineEnd = model.source.indexOf("\n", pair.value.range[1]);
    const start = lineEnd < 0 ? model.source.length : lineEnd + 1;
    return {
      start,
      end: start,
      text: lineEnd < 0 ? `${eol}${indent}${key}: ${text}` : `${indent}${key}: ${text}${eol}`,
      line: keyPosition.line + 1,
      path: yamlPath,
      value
    };
  }
  return "unsupported-yaml-shape";
}

function valueKey(value: SettingValue): string {
  return `${typeof value}:${String(value)}`;
}

async function analyze(options: DriftOptions): Promise<Analysis> {
  const root = await realpath(path.resolve(options.workspaceRoot ?? process.cwd()));
  const directory = await workflowDirectory(root);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const catalog = new Map<string, CatalogEntry>();
  const models: Model[] = [];
  for (const file of await resolveGroup(root, directory, options)) models.push(await loadModel(file, root, maxBytes, catalog));
  let reference: Model | undefined;
  if (options.baselinePath) {
    const baselineFile = await resolveWorkflowFile(root, directory, options.baselinePath);
    reference = models.find((model) => samePath(model.file, baselineFile)) ?? await loadModel(baselineFile, root, maxBytes, catalog);
  }

  const edits = new Map<string, Edit>();
  const settings: DriftSetting[] = [];
  for (const settingKey of [...catalog.keys()].sort()) {
    const entry = catalog.get(settingKey)!;
    const holders = models.filter((model) => model.anchors.has(entry.anchor));
    if (reference ? !reference.anchors.has(entry.anchor) : holders.length < 2) continue;

    let baseline: SettingValue | null = null;
    let baselineBasis: DriftSetting["baselineBasis"] = "none";
    if (reference) {
      baselineBasis = "file";
      baseline = reference.settings.get(settingKey) ?? null;
    } else {
      const votes = new Map<string, { value: SettingValue; count: number }>();
      for (const model of holders) {
        const value = model.settings.get(settingKey);
        if (value === undefined) continue;
        const vote = votes.get(valueKey(value)) ?? { value, count: 0 };
        vote.count += 1;
        votes.set(valueKey(value), vote);
      }
      const top = [...votes.values()].sort((left, right) => right.count - left.count)[0];
      if (top && top.count * 2 > holders.length) {
        baseline = top.value;
        baselineBasis = "majority";
      } else if (holders.filter((model) => !model.settings.has(settingKey) && !model.nonScalar.has(settingKey)).length * 2 > holders.length) {
        baselineBasis = "majority";
      }
    }
    const referenceShape = reference?.nonScalar.get(settingKey);
    const absentBaseline = baseline === null && baselineBasis !== "none" && referenceShape === undefined;
    const redact = (value: SettingValue | null): SettingValue | null => entry.protectedReason === "secret" && value !== null ? REDACTED : value;

    const deviations: DriftDeviation[] = [];
    const signatures = new Set<string>();
    let agreeing = 0;
    for (const model of holders) {
      if (model === reference) continue;
      const current = model.settings.get(settingKey);
      const shape = model.nonScalar.get(settingKey);
      if (referenceShape !== undefined ? shape === referenceShape : baseline !== null && current === baseline) {
        agreeing += 1;
        continue;
      }
      const yamlPath = [...model.anchors.get(entry.anchor)!, ...entry.field];
      const kind: DriftDeviation["kind"] = shape !== undefined ? "non-scalar"
        : current === undefined ? "missing"
          : absentBaseline ? "extra" : "different";
      if (absentBaseline && kind === "missing") {
        agreeing += 1;
        continue;
      }
      signatures.add(shape !== undefined ? `shape:${shape}` : `${kind}:${typeof current}:${String(current)}`);
      const node = current === undefined ? undefined : model.document.getIn(yamlPath, true) as { range?: [number, number, number] } | undefined;
      const deviation: DriftDeviation = {
        file: model.relativePath,
        kind,
        current: redact(current ?? null),
        line: node?.range ? model.lineCounter.linePos(node.range[0]).line : undefined,
        fixable: false
      };
      let blockedBy: string | undefined = entry.protectedReason
        ?? (hasExpression(current) || hasExpression(baseline) ? "expression" : undefined)
        ?? (kind === "non-scalar" || referenceShape !== undefined ? "unsupported-yaml-shape" : undefined)
        ?? (baseline === null ? (absentBaseline ? "not-in-baseline" : "no-majority-baseline") : undefined)
        ?? model.editBlock;
      if (!blockedBy) {
        const edit = kind === "missing" ? planInsert(model, yamlPath, baseline!) : planReplace(model, yamlPath, baseline!);
        if (typeof edit === "string") blockedBy = edit;
        else edits.set(editKey(model.relativePath, settingKey), edit);
      }
      deviation.fixable = !blockedBy;
      if (blockedBy) deviation.blockedBy = blockedBy;
      deviations.push(deviation);
    }
    const disagreement = baselineBasis !== "none" ? deviations.length > 0 : signatures.size > 1;
    if (!disagreement) continue;
    settings.push({ settingKey, baseline: redact(baseline), baselineBasis, agreeing, holders: holders.length, deviations });
  }

  const files = models.map((model) => ({ path: model.relativePath, hash: model.hash }));
  const allDeviations = settings.flatMap((setting) => setting.deviations);
  const report: DriftReport = {
    schemaVersion: "1.0.0",
    domain: "pipe-xray",
    workspaceRoot: root,
    criteria: {
      selection: options.files?.length ? "files" : options.pattern ? "pattern" : "all",
      ...(options.pattern && !options.files?.length ? { pattern: options.pattern } : {}),
      baseline: reference
        ? `file:${reference.relativePath} (only jobs and steps that exist in this file are compared)`
        : "majority: the value, or absence, shared by more than half of the workflows that hold the same job or step",
      alignment: "Jobs align by job id. Steps align by action name without its ref, then by step id, then by step name; repeats get #n. Steps without a label, and labels containing [ ] or ending in #n, are not compared.",
      comparedFields: {
        workflow: [...ROOT_FIELDS, "permissions"],
        job: [...JOB_FIELDS, "permissions"],
        step: [...STEP_FIELDS, "uses", "with.<input>"]
      },
      neverModified: ["runs-on", "permissions", "with inputs named like token/secret/pass/credential/key/auth/cert (values are redacted)", "values containing ${{ }} expressions", "non-scalar, multi-line, or non-round-trippable numeric values", "files that use YAML aliases"]
    },
    groupHash: sha256(JSON.stringify([files, reference ? [reference.relativePath, reference.hash] : null])),
    files,
    summary: {
      fileCount: models.length,
      driftSettingCount: settings.length,
      deviationCount: allDeviations.length,
      fixableCount: allDeviations.filter((deviation) => deviation.fixable).length,
      blockedCount: allDeviations.filter((deviation) => !deviation.fixable).length
    },
    settings
  };
  return { root, models, report, edits };
}

export async function compareWorkflows(options: DriftOptions = {}): Promise<DriftReport> {
  return (await analyze(options)).report;
}

function applyEdits(model: Model, edits: Edit[]): string {
  let output = model.source;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    output = `${output.slice(0, edit.start)}${edit.text}${output.slice(edit.end)}`;
  }
  const document = parseDocument(output, { uniqueKeys: true });
  if (document.errors.length > 0) throw new Error(`${model.relativePath}: the planned edit does not produce valid YAML.`);
  const expected = structuredClone(model.js) as unknown;
  for (const edit of edits) {
    let holder = expected as Record<string | number, unknown>;
    for (const part of edit.path.slice(0, -1)) holder = holder[part] as Record<string | number, unknown>;
    holder[edit.path[edit.path.length - 1]!] = edit.value;
  }
  if (!isDeepStrictEqual(document.toJS({ maxAliasCount: 100 }), expected)) {
    throw new Error(`${model.relativePath}: the planned edit would change values outside the allowed settings.`);
  }
  if ((model.source.match(EXPRESSION) ?? []).join("\n") !== (output.match(EXPRESSION) ?? []).join("\n")) {
    throw new Error(`${model.relativePath}: the planned edit would change a \${{ }} expression.`);
  }
  return output;
}

function tryEdits(model: Model, edits: Edit[]): string | undefined {
  try {
    return applyEdits(model, edits);
  } catch {
    return undefined;
  }
}

// Restores only files whose bytes differ from the original; returns the paths that could not be restored.
async function restoreFiles(written: { model: Model }[]): Promise<string[]> {
  const failed: string[] = [];
  for (const { model } of written) {
    try {
      if (sha256(await readFile(model.file)) === model.hash) continue;
      await writeFile(model.file, model.bytes);
      if (sha256(await readFile(model.file)) !== model.hash) failed.push(model.relativePath);
    } catch {
      failed.push(model.relativePath);
    }
  }
  return failed;
}

function snapshotDirectory(root: string, snapshotId: string): string {
  if (!SNAPSHOT_ID.test(snapshotId)) throw new Error("snapshotId must contain only letters, digits, and hyphens.");
  return path.join(root, ".xray", "pipe-xray", "snapshots", snapshotId);
}

async function assertInsideWorkspace(root: string, directory: string): Promise<void> {
  if (!inside(root, await realpath(directory))) throw new Error("The snapshot directory resolves outside the workspace.");
}

export async function fixDrift(options: FixDriftOptions): Promise<Record<string, unknown>> {
  const requested = [...new Set(options.settings ?? [])].sort();
  if (requested.length === 0) throw new Error("settings must list at least one settingKey from pipex_compare_workflows.");
  const analysis = await analyze(options);
  const pinned: DriftOptions = { ...options, workspaceRoot: analysis.root, files: analysis.models.map((model) => model.file), pattern: undefined };

  type Change = { file: string; settingKey: string; from: SettingValue | null; to: SettingValue; line: number };
  const changes: Change[] = [];
  const skipped: { file: string; settingKey: string; blockedBy: string }[] = [];
  const candidates = new Map<string, { edit: Edit; change: Change }[]>();
  for (const settingKey of requested) {
    const setting = analysis.report.settings.find((candidate) => candidate.settingKey === settingKey);
    if (!setting) throw new Error(`${settingKey} is not a drifting setting in this workflow group.`);
    for (const deviation of setting.deviations) {
      const edit = analysis.edits.get(editKey(deviation.file, settingKey));
      if (!deviation.fixable || !edit) {
        skipped.push({ file: deviation.file, settingKey, blockedBy: deviation.blockedBy ?? "unsupported-yaml-shape" });
        continue;
      }
      candidates.set(deviation.file, [...(candidates.get(deviation.file) ?? []), { edit, change: { file: deviation.file, settingKey, from: deviation.current, to: edit.value, line: edit.line } }]);
    }
  }

  const changed: { model: Model; content: Buffer; afterHash: string }[] = [];
  for (const model of analysis.models) {
    let items = candidates.get(model.relativePath) ?? [];
    if (items.length === 0) continue;
    let output = tryEdits(model, items.map((item) => item.edit));
    if (output === undefined) {
      // Keep only edits that verify on their own, then verify the kept set together.
      const kept = items.filter((item) => tryEdits(model, [item.edit]) !== undefined);
      output = kept.length > 0 ? tryEdits(model, kept.map((item) => item.edit)) : undefined;
      const accepted = output === undefined ? [] : kept;
      for (const item of items) {
        if (!accepted.includes(item)) skipped.push({ file: model.relativePath, settingKey: item.change.settingKey, blockedBy: "unverifiable-edit" });
      }
      items = accepted;
    }
    if (output === undefined) continue;
    changes.push(...items.map((item) => item.change));
    const content = Buffer.from(output, "utf8");
    changed.push({ model, content, afterHash: sha256(content) });
  }
  const base = { schemaVersion: "1.0.0", domain: "pipe-xray", workspaceRoot: analysis.root, groupHash: analysis.report.groupHash, changes, skipped };
  if (changes.length === 0) return { ...base, status: "nothing_to_fix", reason: "No requested setting has a deviation that the fix policy may change." };

  const planId = sha256(JSON.stringify([requested, changed.map((item) => [item.model.relativePath, item.model.hash, item.afterHash])]));
  if (!options.apply) {
    return { ...base, status: "planned", planId, reason: "Nothing was written. Call again with apply: true and expectedPlanId to apply this plan." };
  }
  if (options.expectedPlanId !== planId) {
    throw new Error("expectedPlanId does not match the current plan. Re-run the plan and review it before applying.");
  }

  const scanOptions = { workspaceRoot: analysis.root, maxBytes: options.maxBytes };
  const before = new Map<string, ScanResult>();
  for (const model of analysis.models) before.set(model.relativePath, await scanWorkflow(model.file, scanOptions));

  const snapshotId = `${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15)}-${planId.slice(0, 12)}`;
  const snapshotRoot = snapshotDirectory(analysis.root, snapshotId);
  for (const level of [".xray", "pipe-xray", "snapshots", snapshotId, "files"].map((_, index, parts) => path.join(analysis.root, ...parts.slice(0, index + 1)))) {
    await mkdir(level, { recursive: true });
    await assertInsideWorkspace(analysis.root, level);
  }
  for (let index = 0; index < changed.length; index += 1) await writeFile(path.join(snapshotRoot, "files", String(index)), changed[index]!.model.bytes);
  const manifest = {
    schemaVersion: "1.0.0",
    snapshotId,
    planId,
    createdAt: new Date().toISOString(),
    files: changed.map((item, index) => ({ path: item.model.relativePath, backup: `files/${index}`, beforeHash: item.model.hash, afterHash: item.afterHash }))
  };
  await writeFile(path.join(snapshotRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const regressions: { file: string; code: string; message: string }[] = [];
  let scannedCount = 0;
  const written: typeof changed = [];
  try {
    for (const item of changed) {
      if (sha256(await readFile(item.model.file)) !== item.model.hash) throw new Error(`${item.model.relativePath} changed after the plan was computed.`);
      written.push(item);
      await writeFile(item.model.file, item.content);
    }
    for (const model of analysis.models) {
      try {
        const diff = diffScanResults(before.get(model.relativePath)!, await scanWorkflow(model.file, scanOptions));
        scannedCount += 1;
        for (const anomaly of diff.regressed) regressions.push({ file: model.relativePath, code: anomaly.code, message: anomaly.message });
      } catch (error: unknown) {
        regressions.push({ file: model.relativePath, code: "RESCAN_FAILED", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (regressions.length === 0) {
      const after = await analyze(pinned);
      for (const change of changes) {
        const remaining = after.report.settings.find((setting) => setting.settingKey === change.settingKey)?.deviations.some((deviation) => deviation.file === change.file);
        if (remaining) regressions.push({ file: change.file, code: "DRIFT_REMAINS", message: `${change.settingKey} still deviates from the baseline after the fix.` });
      }
    }
  } catch (error: unknown) {
    regressions.push({ file: "", code: "APPLY_FAILED", message: error instanceof Error ? error.message : String(error) });
  }

  if (regressions.length > 0) {
    const failed = await restoreFiles(written);
    if (failed.length > 0) {
      throw new Error(`Rollback could not restore ${failed.join(", ")}. Their original bytes are kept in ${snapshotRoot}.`);
    }
    await rm(snapshotRoot, { recursive: true, force: true });
    return { ...base, status: "rolled_back", planId, regressions, reason: "The post-fix verification failed; every changed workflow was restored to its original bytes." };
  }
  return {
    ...base,
    status: "applied",
    planId,
    snapshotId,
    verification: { scannedCount, regressedCount: 0, changedFileCount: changed.length },
    reason: "The fix passed the full-group rescan. Use pipex_restore_drift_fix with snapshotId to return to the original state."
  };
}

export async function restoreDriftFix(options: { workspaceRoot?: string; snapshotId: string; maxBytes?: number }): Promise<Record<string, unknown>> {
  const root = await realpath(path.resolve(options.workspaceRoot ?? process.cwd()));
  const directory = await workflowDirectory(root);
  const snapshotRoot = snapshotDirectory(root, String(options.snapshotId ?? ""));
  let manifest: { files: { path: string; backup: string; beforeHash: string; afterHash: string }[]; restoredAt?: string };
  try {
    await assertInsideWorkspace(root, snapshotRoot);
    manifest = JSON.parse(await readFile(path.join(snapshotRoot, "manifest.json"), "utf8"));
  } catch {
    throw new Error(`Snapshot ${options.snapshotId} does not exist in this workspace.`);
  }
  const valid = Array.isArray(manifest?.files) && manifest.files.every((entry) => entry !== null && typeof entry === "object"
    && [entry.path, entry.backup, entry.beforeHash, entry.afterHash].every((value) => typeof value === "string") && /^files\/\d+$/.test(entry.backup));
  if (!valid) throw new Error("Snapshot manifest is invalid.");
  const pending: { file: string; relativePath: string; bytes: Buffer }[] = [];
  const results: { file: string; status: "restored" | "already-original" }[] = [];
  for (const entry of manifest.files) {
    const file = await resolveWorkflowFile(root, directory, entry.path);
    const currentHash = sha256(await readFile(file));
    if (currentHash === entry.beforeHash) {
      results.push({ file: entry.path, status: "already-original" });
      continue;
    }
    if (currentHash !== entry.afterHash) throw new Error(`${entry.path} changed after the fix; nothing was restored. Resolve the newer edit manually.`);
    const bytes = await readFile(path.join(snapshotRoot, entry.backup));
    if (sha256(bytes) !== entry.beforeHash) throw new Error(`Snapshot backup for ${entry.path} is corrupted; nothing was restored.`);
    pending.push({ file, relativePath: entry.path, bytes });
  }
  for (const item of pending) {
    await writeFile(item.file, item.bytes);
    results.push({ file: item.relativePath, status: "restored" });
  }
  const scans: { file: string; errorCount?: number; warningCount?: number; scanError?: string }[] = [];
  for (const entry of manifest.files) {
    try {
      const scan = await scanWorkflow(path.join(root, entry.path), { workspaceRoot: root, maxBytes: options.maxBytes });
      scans.push({ file: entry.path, errorCount: scan.summary.errorCount, warningCount: scan.summary.warningCount });
    } catch (error: unknown) {
      scans.push({ file: entry.path, scanError: error instanceof Error ? error.message : String(error) });
    }
  }
  await writeFile(path.join(snapshotRoot, "manifest.json"), `${JSON.stringify({ ...manifest, restoredAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  return { schemaVersion: "1.0.0", domain: "pipe-xray", status: "restored", snapshotId: options.snapshotId, files: results.sort((left, right) => left.file.localeCompare(right.file, "en")), scans };
}

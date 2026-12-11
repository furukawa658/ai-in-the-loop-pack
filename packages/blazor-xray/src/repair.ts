import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { BlazorRepairResult, BlazorScanOptions, BlazorSourceEdit } from "./model.js";
import { findMatchingBrace, maskCommentsAndLiterals } from "./parser.js";
import { scanBlazorProject, discoverBlazorProjectFiles } from "./project.js";
import { scanBlazor, scanBlazorContent } from "./scanner.js";

function hash(source: string | Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

export function editsFromScan(source: string, scan: ScanResult): BlazorSourceEdit[] {
  const edits: BlazorSourceEdit[] = [];
  for (const anomaly of scan.anomalies) {
    for (const patch of anomaly.suggestedPatches ?? []) {
      const start = patch.arguments.start;
      const end = patch.arguments.end;
      const replacement = patch.arguments.replacement;
      if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
      if (start < 0 || end < start || end > source.length) continue;
      edits.push({ start, end, replacement, description: patch.rationale });
    }
  }
  return [...new Map(edits.map((edit) => [`${edit.start}:${edit.end}:${edit.replacement}`, edit])).values()];
}

export function applyBlazorEdits(source: string, edits: BlazorSourceEdit[]): { source: string; applied: BlazorSourceEdit[] } {
  const unique = [...new Map(edits.map((edit) => [`${edit.start}:${edit.end}:${edit.replacement}`, edit])).values()];
  const selected: BlazorSourceEdit[] = [];
  for (const edit of unique.sort((left, right) => (right.end - right.start) - (left.end - left.start) || left.start - right.start)) {
    const overlaps = selected.some((item) => edit.start < item.end && edit.end > item.start);
    if (!overlaps) selected.push(edit);
  }
  let result = source;
  const applied: BlazorSourceEdit[] = [];
  for (const edit of selected.sort((left, right) => right.start - left.start || right.end - left.end)) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    applied.push(edit);
  }
  return { source: result, applied: applied.reverse() };
}

function promoteAwaitingMethods(source: string): BlazorSourceEdit[] {
  const masked = maskCommentsAndLiterals(source);
  const edits: BlazorSourceEdit[] = [];
  const regex = /\b((?:(?:public|private|internal|protected|static|virtual|override|sealed|partial)\s+)*)((?:async)\s+)?([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(masked)) !== null) {
    if (match[2]) continue;
    const openBrace = match.index + match[0].lastIndexOf("{");
    const end = findMatchingBrace(source, openBrace);
    if (!/\bawait\b/.test(source.slice(openBrace, end))) continue;
    const returnType = match[3] ?? "void";
    const newReturnType = returnType === "void" ? "Task" : /^(?:System\.Threading\.Tasks\.)?Task(?:<.+>)?$/.test(returnType) ? returnType : `Task<${returnType}>`;
    const modifiers = match[1]?.trim() ?? "";
    const name = match[4] ?? "Method";
    const asyncName = /^(OnInitialized|OnParametersSet)$/.test(name) ? `${name}Async` : name;
    const prefix = modifiers ? `${modifiers} ` : "";
    edits.push({
      start: match.index,
      end: match.index + match[0].length,
      replacement: `${prefix}async ${newReturnType} ${asyncName}(${match[5] ?? ""}) {`,
      description: `Promote ${name} to async Task`
    });
    regex.lastIndex = Math.max(regex.lastIndex, end);
  }
  return edits;
}

function regressions(before: ScanResult, after: ScanResult): XrayAnomaly[] {
  const available = new Map<string, number>();
  for (const anomaly of before.anomalies.filter((item) => item.severity === "error")) {
    const key = `${anomaly.code}\0${anomaly.message}`;
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  return after.anomalies.filter((item) => {
    if (item.severity !== "error") return false;
    const key = `${item.code}\0${item.message}`;
    const count = available.get(key) ?? 0;
    if (count > 0) { available.set(key, count - 1); return false; }
    return true;
  });
}

export function repairBlazorSource(filePath: string, source: string, options: BlazorScanOptions = {}): {
  source: string;
  before: ScanResult;
  after: ScanResult;
  actions: string[];
  rounds: number;
} {
  const before = scanBlazorContent(filePath, source, options);
  let current = source;
  const actions: string[] = [];
  let rounds = 0;
  for (let round = 0; round < 2; round += 1) {
    const scan = scanBlazorContent(filePath, current, options);
    const first = applyBlazorEdits(current, editsFromScan(current, scan));
    const promoted = first.source !== current && scan.anomalies.some((item) => item.code === "BLZ-001")
      ? applyBlazorEdits(first.source, promoteAwaitingMethods(first.source))
      : first;
    if (promoted.source === current) break;
    current = promoted.source;
    actions.push(...first.applied.map((item) => item.description), ...promoted.applied.filter((item) => !first.applied.includes(item)).map((item) => item.description));
    rounds += 1;
  }
  return { source: current, before, after: scanBlazorContent(filePath, current, options), actions, rounds };
}

export async function repairBlazor(filePath: string, options: BlazorScanOptions = {}): Promise<BlazorRepairResult> {
  const absolute = path.resolve(filePath);
  const information = await stat(absolute);
  if (information.size > (options.maxBytes ?? 4 * 1024 * 1024)) throw new Error("Blazor source exceeds maxBytes.");
  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const before = await scanBlazor(absolute, options);
  if (hash(bytes) !== before.targetHash) throw new Error("The Blazor source changed between scan and repair; no repair was applied.");
  const repaired = repairBlazorSource(absolute, source, options);
  const introduced = regressions(before, repaired.after);
  const guard = {
    allowed: introduced.length === 0 && repaired.after.summary.errorCount <= before.summary.errorCount,
    violations: introduced.map((item) => `Repair introduced ${item.code}: ${item.message}`),
    beforeErrors: before.summary.errorCount,
    afterErrors: repaired.after.summary.errorCount
  };
  if (!guard.allowed || repaired.source === source) return { before, after: before, modified: false, actions: [], rounds: repaired.rounds, guard };
  await writeFile(absolute, repaired.source, "utf8");
  try {
    const after = await scanBlazor(absolute, options);
    const verificationRegressions = regressions(before, after);
    if (verificationRegressions.length > 0 || after.summary.errorCount > before.summary.errorCount) {
      await writeFile(absolute, source, "utf8");
      const restored = await scanBlazor(absolute, options);
      return {
        before,
        after: restored,
        modified: false,
        actions: [],
        rounds: repaired.rounds,
        guard: {
          allowed: false,
          violations: verificationRegressions.map((item) => `Repair introduced ${item.code}: ${item.message}`),
          beforeErrors: before.summary.errorCount,
          afterErrors: restored.summary.errorCount
        }
      };
    }
    return { before, after, modified: true, actions: repaired.actions, rounds: repaired.rounds, guard: { ...guard, afterErrors: after.summary.errorCount } };
  } catch (error: unknown) {
    await writeFile(absolute, source, "utf8");
    throw error;
  }
}

export interface BlazorTargetRepairResult {
  before: ScanResult;
  after: ScanResult;
  modified: string[];
  rejected: Array<{ filePath: string; reason: string }>;
  actions: string[];
  rounds: number;
}

export async function repairBlazorTarget(targetPath: string, options: BlazorScanOptions = {}): Promise<BlazorTargetRepairResult> {
  const absolute = path.resolve(targetPath);
  const information = await stat(absolute);
  if (information.isFile()) {
    const result = await repairBlazor(absolute, options);
    return {
      before: result.before,
      after: result.after,
      modified: result.modified ? [absolute] : [],
      rejected: result.guard.allowed ? [] : [{ filePath: absolute, reason: result.guard.violations.join(" ") }],
      actions: result.actions,
      rounds: result.rounds
    };
  }
  const before = (await scanBlazorProject(absolute, options)).scan;
  const files = await discoverBlazorProjectFiles(absolute, options.maxFiles ?? 1000);
  const snapshots = new Map<string, string>();
  for (const filePath of files) snapshots.set(filePath, await readFile(filePath, "utf8"));
  const modified: string[] = [];
  const rejected: Array<{ filePath: string; reason: string }> = [];
  const actions: string[] = [];
  let rounds = 0;
  try {
    for (const filePath of files) {
      const snapshot = snapshots.get(filePath);
      const current = await readFile(filePath, "utf8");
      if (snapshot === undefined || current !== snapshot) {
        throw new Error(`Blazor project file changed during repair; rollback required: ${filePath}`);
      }
      const result = await repairBlazor(filePath, options);
      if (result.modified) modified.push(filePath);
      if (!result.guard.allowed) rejected.push({ filePath, reason: result.guard.violations.join(" ") });
      actions.push(...result.actions);
      rounds = Math.max(rounds, result.rounds);
    }
    const after = (await scanBlazorProject(absolute, options)).scan;
    if (after.summary.errorCount > before.summary.errorCount) {
      await Promise.all([...snapshots].map(([filePath, source]) => writeFile(filePath, source, "utf8")));
      const restored = (await scanBlazorProject(absolute, options)).scan;
      throw new Error(`Project repair increased errors and was rolled back (restored ${restored.summary.errorCount} error(s)).`);
    }
    return { before, after, modified, rejected, actions, rounds };
  } catch (error: unknown) {
    if (modified.length > 0) await Promise.all([...snapshots].map(([filePath, source]) => writeFile(filePath, source, "utf8")));
    throw error;
  }
}

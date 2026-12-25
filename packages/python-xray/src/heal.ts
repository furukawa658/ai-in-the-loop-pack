import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parsePythonModule } from "./parser.js";
import { scanPython } from "./scanner.js";

export interface PythonHealOptions {
  maxRounds?: number;
  dryRun?: boolean;
}

export interface PythonHealRound {
  round: number;
  applied: number;
  beforeErrors: number;
  afterErrors: number;
  rolledBack: boolean;
  regressed: XrayAnomaly[];
}

export interface PythonHealResult {
  targetPath: string;
  converged: boolean;
  modified: boolean;
  rolledBack: boolean;
  totalApplied: number;
  rounds: PythonHealRound[];
  forbiddenMoves: string[];
  before: ScanResult;
  after: ScanResult;
}

export interface PythonHealRuntime {
  scan(targetPath: string): Promise<ScanResult>;
}

const defaultRuntime: PythonHealRuntime = { scan: scanPython };

interface TextPatch {
  file: string;
  start: number;
  end: number;
  replacement: string;
  key: string;
}

function patches(scan: ScanResult, forbidden: Set<string>): TextPatch[] {
  const result: TextPatch[] = [];
  for (const anomaly of scan.anomalies) {
    for (const patch of anomaly.suggestedPatches ?? []) {
      const file = patch.arguments.file;
      const start = patch.arguments.start;
      const end = patch.arguments.end;
      const replacement = patch.arguments.replacement;
      if (typeof file !== "string" || typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
      const key = `${anomaly.code}:${file}:${start}:${end}:${replacement}`;
      if (!forbidden.has(key)) result.push({ file, start, end, replacement, key });
    }
  }
  return result;
}

function signature(anomaly: XrayAnomaly): string {
  const file = typeof anomaly.evidence.file === "string" ? anomaly.evidence.file : anomaly.targetIds[0] ?? "";
  return `${anomaly.code}:${file}:${anomaly.message}`;
}

function isAllowedAsyncioChain(anomaly: XrayAnomaly): boolean {
  return anomaly.code === "PY-006" && anomaly.evidence.pattern === "missing-asyncio-import" && Boolean(anomaly.suggestedPatches?.length);
}

function hasRegression(before: ScanResult, after: ScanResult): XrayAnomaly[] {
  const previous = new Set(before.anomalies.map(signature));
  return after.anomalies.filter((anomaly) =>
    anomaly.severity === "error" &&
    !previous.has(signature(anomaly)) &&
    !isAllowedAsyncioChain(anomaly)
  );
}

async function snapshot(files: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const file of new Set(files)) result.set(file, await readFile(file, "utf8"));
  return result;
}

async function restore(original: Map<string, string>): Promise<void> {
  for (const [file, source] of original) await writeFile(file, source, "utf8");
}

async function apply(candidates: TextPatch[]): Promise<{ applied: number; skipped: string[] }> {
  const grouped = new Map<string, TextPatch[]>();
  for (const candidate of candidates) {
    const list = grouped.get(candidate.file) ?? [];
    list.push(candidate);
    grouped.set(candidate.file, list);
  }
  let applied = 0;
  const skipped: string[] = [];
  const prepared = new Map<string, string>();
  for (const [file, edits] of grouped) {
    const original = await readFile(file, "utf8");
    const originalModule = await parsePythonModule(path.dirname(file), file, original);
    let source = original;
    const sorted = [...edits].sort((left, right) => right.start - left.start || right.end - left.end);
    let lastStart = source.length + 1;
    for (const edit of sorted) {
      if (edit.start < 0 || edit.end < edit.start || edit.end > source.length || edit.end > lastStart) {
        skipped.push(edit.key);
        continue;
      }
      source = `${source.slice(0, edit.start)}${edit.replacement}${source.slice(edit.end)}`;
      lastStart = edit.start;
      applied += 1;
    }
    const proposedModule = await parsePythonModule(path.dirname(file), file, source);
    if (proposedModule.parseErrors.length > originalModule.parseErrors.length) {
      throw new Error(`Repair would increase Python syntax errors in ${file}`);
    }
    prepared.set(file, source);
  }
  for (const [file, source] of prepared) await writeFile(file, source, "utf8");
  return { applied, skipped };
}

export async function healPython(
  targetPath: string,
  options: PythonHealOptions = {},
  runtime: PythonHealRuntime = defaultRuntime
): Promise<PythonHealResult> {
  const before = await runtime.scan(targetPath);
  let current = before;
  let totalApplied = 0;
  let rolledBack = false;
  const rounds: PythonHealRound[] = [];
  const forbidden = new Set<string>();
  const maxRounds = Math.min(5, Math.max(1, options.maxRounds ?? 3));

  for (let round = 1; round <= maxRounds; round += 1) {
    const candidates = patches(current, forbidden);
    if (candidates.length === 0 || options.dryRun === true) break;
    const original = await snapshot(candidates.map((candidate) => candidate.file));
    let application: Awaited<ReturnType<typeof apply>>;
    let after: ScanResult;
    try {
      application = await apply(candidates);
      for (const skipped of application.skipped) forbidden.add(skipped);
      if (application.applied === 0) break;
      after = await runtime.scan(targetPath);
    } catch (error: unknown) {
      await restore(original);
      current = await runtime.scan(targetPath);
      rolledBack = true;
      rounds.push({
        round,
        applied: 0,
        beforeErrors: current.summary.errorCount,
        afterErrors: current.summary.errorCount,
        rolledBack: true,
        regressed: []
      });
      break;
    }
    const regressed = hasRegression(current, after);
    if (regressed.length > 0) {
      await restore(original);
      for (const candidate of candidates) forbidden.add(candidate.key);
      const restored = await runtime.scan(targetPath);
      rolledBack = true;
      rounds.push({ round, applied: 0, beforeErrors: current.summary.errorCount, afterErrors: restored.summary.errorCount, rolledBack: true, regressed });
      current = restored;
      continue;
    }
    totalApplied += application.applied;
    rounds.push({ round, applied: application.applied, beforeErrors: current.summary.errorCount, afterErrors: after.summary.errorCount, rolledBack: false, regressed: [] });
    current = after;
    if (current.summary.errorCount === 0) break;
  }

  return {
    targetPath,
    converged: current.summary.errorCount === 0,
    modified: totalApplied > 0,
    rolledBack,
    totalApplied,
    rounds,
    forbiddenMoves: [...forbidden].sort(),
    before,
    after: current
  };
}

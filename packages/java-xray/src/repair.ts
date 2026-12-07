import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { parseJavaSource } from "./parser.js";
import { evaluateJavaRules } from "./rules.js";
import type { JavaTextEdit } from "./types.js";
import { discoverJavaFiles } from "./workspace.js";
import { scanJava, type JavaScanOptions } from "./scanner.js";

export interface JavaRepairResult {
  schemaVersion: "1.0.0";
  before: ScanResult;
  after: ScanResult;
  modified: boolean;
  rolledBack: boolean;
  actions: string[];
}

function nonOverlapping(edits: JavaTextEdit[]): JavaTextEdit[] {
  const selected: JavaTextEdit[] = [];
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of [...edits].sort((left, right) => right.startOffset - left.startOffset || right.endOffset - left.endOffset)) {
    if (edit.endOffset <= previousStart) {
      selected.push(edit);
      previousStart = edit.startOffset;
    }
  }
  return selected;
}

function applyEdits(source: string, edits: JavaTextEdit[]): string {
  let output = source;
  for (const edit of nonOverlapping(edits)) {
    output = output.slice(0, edit.startOffset) + edit.replacement + output.slice(edit.endOffset);
  }
  return output;
}

function introducedAnomalies(before: ScanResult, after: ScanResult): string[] {
  const beforeCounts = new Map<string, number>();
  for (const anomaly of before.anomalies) {
    const key = `${anomaly.severity}\u0000${anomaly.code}\u0000${anomaly.message}`;
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
  }
  const introduced: string[] = [];
  for (const anomaly of after.anomalies) {
    const key = `${anomaly.severity}\u0000${anomaly.code}\u0000${anomaly.message}`;
    const count = beforeCounts.get(key) ?? 0;
    if (count > 0) beforeCounts.set(key, count - 1);
    else introduced.push(key.replaceAll("\u0000", ": "));
  }
  return introduced;
}

export async function repairJava(targetPath: string, options: JavaScanOptions = {}): Promise<JavaRepairResult> {
  const before = await scanJava(targetPath, options);
  const { files, limited } = await discoverJavaFiles(targetPath, options.maxFiles);
  if (limited) throw new Error("JAVA-X-RAY refuses to repair a directory after a truncated scan.");
  const originals = new Map<string, string>();
  const replacements = new Map<string, string>();
  const actions: string[] = [];
  for (let unitIndex = 0; unitIndex < files.length; unitIndex += 1) {
    const file = files[unitIndex];
    if (!file) continue;
    const source = await readFile(file, "utf8");
    originals.set(file, source);
    const { snapshot } = parseJavaSource(file, source);
    const { edits } = evaluateJavaRules(source, snapshot, unitIndex);
    if (edits.length === 0) continue;
    replacements.set(file, applyEdits(source, edits));
    actions.push(...nonOverlapping(edits).map((edit) => `${path.relative(path.resolve(targetPath), file)}: ${edit.description}`));
  }
  for (const [file, source] of replacements) await writeFile(file, source, "utf8");
  let after = await scanJava(targetPath);
  const regressions = introducedAnomalies(before, after);
  const rolledBack = regressions.length > 0;
  if (rolledBack) {
    for (const [file, source] of originals) await writeFile(file, source, "utf8");
    after = await scanJava(targetPath);
  }
  return {
    schemaVersion: "1.0.0",
    before,
    after,
    modified: replacements.size > 0 && !rolledBack,
    rolledBack,
    actions: rolledBack ? [] : actions
  };
}

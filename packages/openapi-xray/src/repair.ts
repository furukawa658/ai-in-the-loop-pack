import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { scanOpenApiContent } from "./scanner.js";
import type { OpenApiTextEdit } from "./types.js";

export interface OpenApiRepairResult {
  targetPath: string;
  modified: boolean;
  rolledBack: boolean;
  actions: Array<{ description: string; start: number; end: number }>;
  before: ScanResult;
  after: ScanResult;
}

export function applyOpenApiEdits(source: string, edits: OpenApiTextEdit[]): { source: string; actions: OpenApiRepairResult["actions"] } {
  const sorted = edits
    .map((edit) => ({ ...edit, boundedStart: Math.max(0, Math.min(edit.start, source.length)), boundedEnd: Math.max(0, Math.min(edit.end, source.length)) }))
    .filter((edit) => edit.boundedEnd >= edit.boundedStart)
    .sort((left, right) => right.boundedStart - left.boundedStart || right.boundedEnd - left.boundedEnd);
  let output = source;
  let lastStart = Number.POSITIVE_INFINITY;
  const actions: OpenApiRepairResult["actions"] = [];
  for (const edit of sorted) {
    if (edit.boundedEnd > lastStart) continue;
    output = `${output.slice(0, edit.boundedStart)}${edit.newText}${output.slice(edit.boundedEnd)}`;
    lastStart = edit.boundedStart;
    actions.push({ description: edit.description, start: edit.boundedStart, end: edit.boundedEnd });
  }
  return { source: output, actions };
}

export async function repairOpenApi(filePath: string, maxPasses = 3): Promise<OpenApiRepairResult> {
  const absolutePath = path.resolve(filePath);
  const original = await readFile(absolutePath, "utf8");
  const before = scanOpenApiContent(absolutePath, original).result;
  let current = original;
  const actions: OpenApiRepairResult["actions"] = [];

  for (let pass = 0; pass < Math.max(1, maxPasses); pass += 1) {
    const scanned = scanOpenApiContent(absolutePath, current);
    const edits = scanned.internals.issues.flatMap((issue) => issue.fix ? [issue.fix] : []);
    if (edits.length === 0) break;
    const applied = applyOpenApiEdits(current, edits);
    if (applied.actions.length === 0 || applied.source === current) break;
    current = applied.source;
    actions.push(...applied.actions);
  }

  const afterCandidate = scanOpenApiContent(absolutePath, current).result;
  const rolledBack = afterCandidate.summary.errorCount > before.summary.errorCount;
  if (rolledBack) current = original;
  if (current !== original) await writeFile(absolutePath, current, "utf8");
  const after = scanOpenApiContent(absolutePath, current).result;
  return {
    targetPath: absolutePath,
    modified: current !== original,
    rolledBack,
    actions: rolledBack ? [] : actions,
    before,
    after
  };
}

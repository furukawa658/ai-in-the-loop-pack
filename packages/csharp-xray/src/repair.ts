import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { CsharpMutationGuard, CsharpScanOptions, CsharpSourceEdit } from "./model.js";
import { findMatchingBrace, maskCommentsAndLiterals, scanCsharp, scanCsharpContent } from "./scanner.js";

const execFileAsync = promisify(execFile);

export interface CsharpRepairResult {
  before: ScanResult;
  after: ScanResult;
  modified: boolean;
  actions: string[];
  guard: CsharpMutationGuard;
}

function hash(source: string | Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

function editsFromScan(source: string, scan: ScanResult): CsharpSourceEdit[] {
  const edits: CsharpSourceEdit[] = [];
  for (const finding of scan.anomalies) {
    for (const patch of finding.suggestedPatches ?? []) {
      const start = patch.arguments.start;
      const end = patch.arguments.end;
      const replacement = patch.arguments.replacement;
      if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
      if (start < 0 || end < start || end > source.length) continue;
      edits.push({ start, end, replacement, description: patch.rationale });
    }
  }
  const unique = new Map<string, CsharpSourceEdit>();
  for (const edit of edits) {
    const key = `${edit.start}:${edit.end}:${edit.replacement}`;
    const existing = unique.get(key);
    if (existing && !existing.description.includes(edit.description)) {
      existing.description = `${existing.description}; ${edit.description}`;
    } else if (!existing) {
      unique.set(key, edit);
    }
  }
  return [...unique.values()];
}

export function applyCsharpEdits(source: string, edits: CsharpSourceEdit[]): { source: string; applied: CsharpSourceEdit[] } {
  const unique = [...new Map(edits.map((edit) => [`${edit.start}:${edit.end}:${edit.replacement}`, edit])).values()];
  const broadestFirst = unique.sort((left, right) => (right.end - right.start) - (left.end - left.start) || left.start - right.start);
  const nonOverlapping: CsharpSourceEdit[] = [];
  for (const edit of broadestFirst) {
    const overlaps = nonOverlapping.some((selected) => edit.start < selected.end && edit.end > selected.start);
    if (!overlaps) nonOverlapping.push(edit);
  }
  let result = source;
  const sorted = nonOverlapping.sort((left, right) => right.start - left.start || right.end - left.end);
  const applied: CsharpSourceEdit[] = [];
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    applied.push(edit);
  }
  return { source: result, applied: applied.reverse() };
}

function promotionEdits(source: string): CsharpSourceEdit[] {
  const masked = maskCommentsAndLiterals(source);
  const edits: CsharpSourceEdit[] = [];
  const method = /\b((?:(?:public|private|internal|protected|static|virtual|override|sealed|partial)\s+)*)((?:async)\s+)?([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = method.exec(source)) !== null) {
    if (match[2]) continue;
    const openBrace = match.index + match[0].lastIndexOf("{");
    const bodyEnd = findMatchingBrace(source, openBrace);
    const body = source.slice(openBrace, bodyEnd);
    if (!/\bawait\b/.test(body)) continue;
    const returnType = match[3] ?? "";
    const asyncReturnType = returnType === "void"
      ? "Task"
      : /^(?:System\.Threading\.Tasks\.)?Task(?:<.+>)?$/.test(returnType)
        ? returnType
        : `Task<${returnType}>`;
    const modifiers = match[1]?.trim() ?? "";
    const prefix = modifiers ? `${modifiers} ` : "";
    const header = `${prefix}async ${asyncReturnType} ${match[4]}(${match[5]}) {`;
    edits.push({ start: match.index, end: match.index + match[0].length, replacement: header, description: "Promote method to async Task" });
    method.lastIndex = bodyEnd;
  }

  const lambda = /(\bMap(?:Get|Post|Put|Delete|Patch)\s*\(\s*"[^"]+"\s*,\s*)(\([^)]*\)|[A-Za-z0-9_]+)\s*=>\s*\{/g;
  while ((match = lambda.exec(source)) !== null) {
    if (!/\S/.test(masked.slice(match.index, match.index + 3))) continue;
    const prefix = match[1] ?? "";
    if (/\basync\s*$/.test(prefix)) continue;
    const openBrace = match.index + match[0].lastIndexOf("{");
    const bodyEnd = findMatchingBrace(source, openBrace);
    if (!/\bawait\b/.test(source.slice(openBrace, bodyEnd))) continue;
    const insertAt = match.index + prefix.length;
    edits.push({ start: insertAt, end: insertAt, replacement: "async ", description: "Promote Minimal API lambda to async" });
    lambda.lastIndex = bodyEnd;
  }

  const expressionLambda = /(\bMap(?:Get|Post|Put|Delete|Patch)\s*\(\s*"[^"]+"\s*,\s*)(\([^)]*\)|[A-Za-z0-9_]+)\s*=>\s*(?!\{)([^;\r\n]+)/g;
  while ((match = expressionLambda.exec(source)) !== null) {
    if (!/\S/.test(masked.slice(match.index, match.index + 3))) continue;
    const expression = source.slice(match.index + match[0].lastIndexOf(match[3] ?? ""));
    if (!/\bawait\b/.test(expression)) continue;
    const insertAt = match.index + (match[1]?.length ?? 0);
    edits.push({ start: insertAt, end: insertAt, replacement: "async ", description: "Promote Minimal API expression lambda to async" });
  }
  return edits;
}

async function nearestProjectFile(filePath: string): Promise<string | undefined> {
  let directory = path.dirname(filePath);
  const root = path.parse(directory).root;
  while (true) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const project = entries.find((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".csproj"));
    if (project) return path.join(directory, project.name);
    if (directory === root) return undefined;
    directory = path.dirname(directory);
  }
}

async function compileErrors(projectFile: string): Promise<string[] | undefined> {
  let output: string;
  try {
    const { stdout, stderr } = await execFileAsync("dotnet", ["build", projectFile, "--no-restore", "--nologo", "-v:minimal"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" }
    });
    output = `${stdout}\n${stderr}`;
  } catch (error: unknown) {
    const failed = error as { stdout?: string; stderr?: string };
    output = `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`;
    if (!/\berror\s+CS\d+\s*:/i.test(output)) return undefined;
  }
  if (/\berror\s+(?:MSB|NETSDK)\d+\s*:/i.test(output)) return undefined;
  return [...output.matchAll(/\berror\s+(CS\d+)\s*:\s*([^\r\n]+)/gi)]
    .map((match) => `${match[1]?.toUpperCase()}:${(match[2] ?? "").replace(/\s+\[[^\]]+\]\s*$/, "").trim()}`)
    .sort();
}

function introducedCompilerErrors(before: string[], after: string[]): string[] {
  const available = new Map<string, number>();
  for (const diagnostic of before) available.set(diagnostic, (available.get(diagnostic) ?? 0) + 1);
  const introduced: string[] = [];
  for (const diagnostic of after) {
    const count = available.get(diagnostic) ?? 0;
    if (count > 0) available.set(diagnostic, count - 1);
    else introduced.push(diagnostic);
  }
  return introduced;
}

function regressions(before: ScanResult, after: ScanResult): XrayAnomaly[] {
  const available = new Map<string, number>();
  for (const finding of before.anomalies.filter((item) => item.severity === "error")) {
    const key = `${finding.code}\0${finding.message}`;
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const introduced: XrayAnomaly[] = [];
  for (const finding of after.anomalies.filter((item) => item.severity === "error")) {
    const key = `${finding.code}\0${finding.message}`;
    const count = available.get(key) ?? 0;
    if (count > 0) available.set(key, count - 1);
    else introduced.push(finding);
  }
  return introduced;
}

export async function repairCsharp(filePath: string, options: CsharpScanOptions = {}): Promise<CsharpRepairResult> {
  const absolute = path.resolve(filePath);
  const before = await scanCsharp(absolute, options);
  const information = await stat(absolute);
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  if (information.size > maxBytes) throw new Error(`C# file exceeds maxBytes (${information.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  if (hash(bytes) !== before.targetHash) throw new Error("The C# file changed between scan and repair; no repair was applied.");
  const source = bytes.toString("utf8");
  if (!Buffer.from(source, "utf8").equals(bytes)) throw new Error("The C# file is not valid UTF-8; no repair was applied.");
  const firstPass = applyCsharpEdits(source, editsFromScan(source, before));
  const repairedAsync = firstPass.source !== source && before.anomalies.some((item) => item.code === "CS-001");
  const promoted = repairedAsync
    ? applyCsharpEdits(firstPass.source, promotionEdits(firstPass.source))
    : firstPass;
  const actions = [...firstPass.applied, ...promoted.applied.filter((item) => !firstPass.applied.includes(item))].map((item) => item.description);
  const afterBytes = Buffer.from(promoted.source, "utf8");
  const provisional = {
    ...before,
    targetHash: hash(afterBytes),
    anomalies: scanCsharpContent(absolute, promoted.source)
  } as ScanResult;
  const introduced = regressions(before, provisional);
  const guard: CsharpMutationGuard = {
    allowed: introduced.length === 0 && provisional.anomalies.filter((item) => item.severity === "error").length <= before.summary.errorCount,
    violations: introduced.map((item) => `Repair introduced ${item.code}: ${item.message}`),
    beforeErrors: before.summary.errorCount,
    afterErrors: provisional.anomalies.filter((item) => item.severity === "error").length
  };
  if (!guard.allowed || promoted.source === source) return { before, after: before, modified: false, actions: [], guard };
  const projectFile = await nearestProjectFile(absolute);
  const compileBefore = projectFile ? await compileErrors(projectFile) : undefined;
  if (projectFile && !compileBefore) {
    return {
      before,
      after: before,
      modified: false,
      actions: [],
      guard: {
        ...guard,
        allowed: false,
        violations: ["Compiler verification was unavailable for the enclosing project; no repair was applied."]
      }
    };
  }
  await writeFile(absolute, promoted.source, "utf8");
  try {
    const after = await scanCsharp(absolute, options);
    const compileAfter = projectFile ? await compileErrors(projectFile) : undefined;
    const verificationRegressions = regressions(before, after);
    const introducedCompile = compileBefore && compileAfter ? introducedCompilerErrors(compileBefore, compileAfter) : [];
    const compileUnavailable = Boolean(projectFile) && !compileAfter;
    if (verificationRegressions.length > 0 || after.summary.errorCount > before.summary.errorCount || introducedCompile.length > 0 || compileUnavailable) {
      await writeFile(absolute, bytes);
      const restored = await scanCsharp(absolute, options);
      return {
        before,
        after: restored,
        modified: false,
        actions: [],
        guard: {
          allowed: false,
          violations: [
            ...verificationRegressions.map((item) => `Repair introduced ${item.code}: ${item.message}`),
            ...introducedCompile.map((diagnostic) => `Repair introduced compiler error ${diagnostic}.`),
            ...(compileUnavailable ? ["Compiler verification became unavailable; the original file was restored."] : [])
          ],
          beforeErrors: before.summary.errorCount,
          afterErrors: restored.summary.errorCount
        }
      };
    }
    return { before, after, modified: true, actions, guard: { ...guard, afterErrors: after.summary.errorCount } };
  } catch (error: unknown) {
    await writeFile(absolute, bytes);
    throw error;
  }
}

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly, XrayPatch } from "@ai-in-the-loop/xray-core";
import { collectPythonFiles, parsePythonModule } from "./parser.js";
import type { PythonScanIssue } from "./types.js";

export interface PythonScanOptions {
  maxFiles?: number;
}

interface ScanContext {
  file: string;
  relative: string;
  unitIndex: number;
  source: string;
  lines: string[];
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function targetHash(files: Array<{ file: string; source: string }>): string {
  return hash(files.map((item) => `${item.file}\0${hash(item.source)}`).sort().join("\n"));
}

function ignoredLine(line: string, ruleId: string): boolean {
  const match = line.match(/python-xray:ignore(?:\s+([A-Z0-9,\s-]+))?/i);
  if (!match) return false;
  const rules = (match[1] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  return rules.length === 0 || rules.includes(ruleId);
}

function offsetAt(source: string, line: number, column = 1): number {
  const lines = source.split("\n");
  let offset = 0;
  for (let index = 0; index < Math.min(line - 1, lines.length); index += 1) offset += (lines[index]?.length ?? 0) + 1;
  return offset + Math.max(0, column - 1);
}

function issue(
  context: ScanContext,
  ruleId: string,
  severity: "error" | "warning" | "info",
  line: number,
  message: string,
  evidence: Record<string, string | number | boolean | null>,
  review: "automatic" | "ai_review" | "human_review",
  edit?: { start: number; end: number; replacement: string; description: string }
): PythonScanIssue {
  const column = Math.max(1, (context.lines[line - 1]?.search(/\S/) ?? 0) + 1);
  return {
    ruleId,
    severity,
    file: context.relative,
    line,
    column,
    message,
    evidence: { file: context.relative, ...evidence },
    repairable: Boolean(edit),
    review,
    edit: edit ? { filePath: context.file, ...edit } : undefined
  };
}

function matchingCloseParenthesis(source: string, openIndex: number): number | undefined {
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "\"" || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

function openEncodingEdit(context: ScanContext, lineIndex: number): PythonScanIssue["edit"] | undefined {
  const line = context.lines[lineIndex] ?? "";
  const call = /\bopen\s*\(/.exec(line);
  if (!call || /\bencoding\s*=/.test(line) || /["'][^"']*[rwxa+]*b[^"']*["']/.test(line)) return undefined;
  const openIndex = line.indexOf("(", call.index);
  const close = matchingCloseParenthesis(line, openIndex);
  if (close === undefined) return undefined;
  const start = offsetAt(context.source, lineIndex + 1, 1) + close;
  return { filePath: context.file, start, end: start, replacement: ', encoding="utf-8"', description: "Add explicit UTF-8 text decoding." };
}

function asyncioImportEdit(context: ScanContext): PythonScanIssue["edit"] | undefined {
  if (/^\s*(?:import\s+asyncio\b|from\s+asyncio\s+import\b)/m.test(context.source)) return undefined;
  const futureMatch = /^from __future__ import [^\n]+\n/.exec(context.source);
  const start = futureMatch?.[0].length ?? 0;
  const newline = context.source.includes("\r\n") ? "\r\n" : "\n";
  return { filePath: context.file, start, end: start, replacement: `import asyncio${newline}`, description: "Add asyncio import for the rewritten async sleep call." };
}

function anomaliesFor(context: ScanContext, sourcePath: string, moduleImports: Awaited<ReturnType<typeof parsePythonModule>>): PythonScanIssue[] {
  const issues: PythonScanIssue[] = [];
  const { source, lines } = context;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (!ignoredLine(raw, "PY-001") && /^except(?:\s+[^:]+)?\s*:\s*(?:#.*)?$/.test(trimmed)) {
      const next = lines.slice(index + 1).find((line) => line.trim().length > 0 && !line.trim().startsWith("#"));
      if (next && /^(?:pass|\.\.\.)\b/.test(next.trim())) {
        issues.push(issue(context, "PY-001", "error", index + 1,
          "Silent exception swallowing blocks autonomous verification.",
          { pattern: "silent-except" }, "ai_review"));
      }
    }
    if (!ignoredLine(raw, "PY-001") && /\braise\s+NotImplementedError\b|\b(?:TODO|FIXME)\b/.test(raw)) {
      issues.push(issue(context, "PY-001", "error", index + 1,
        "Unimplemented or deferred code remains in the completion path.",
        { pattern: /NotImplementedError/.test(raw) ? "not-implemented" : "todo" }, "ai_review"));
    }
    if (!ignoredLine(raw, "PY-003") && /#\s*type:\s*ignore\b/.test(raw)) {
      issues.push(issue(context, "PY-003", "error", index + 1,
        'Inline "# type: ignore" bypasses the underlying type mismatch.',
        { pattern: "type-ignore" }, "ai_review"));
    }
    if (!ignoredLine(raw, "PY-003") && (/(?:^|[^A-Za-z0-9_])Any(?:\b|\[)/.test(raw) || /\bcast\s*\(/.test(raw))) {
      issues.push(issue(context, "PY-003", "warning", index + 1,
        "Unconstrained Any or forced cast can hide a contract mismatch.",
        { pattern: /\bcast\s*\(/.test(raw) ? "cast" : "Any" }, "ai_review"));
    }
    if (!ignoredLine(raw, "PY-004") && /^\s*(?:async\s+)?def\s+\w+.*=\s*(?:\[\]|\{\})\s*[,)]/.test(raw)) {
      issues.push(issue(context, "PY-004", "error", index + 1,
        "Mutable default argument shares state across calls.",
        { pattern: raw.includes("[]") ? "list-default" : "dict-default" }, "ai_review"));
    }
    if (!ignoredLine(raw, "PY-004") && /@(?:validator|root_validator)\b|\s\.dict\s*\(/.test(raw)) {
      issues.push(issue(context, "PY-004", "warning", index + 1,
        "Pydantic v1-style validation or serialization needs a version-aware migration review.",
        { pattern: "pydantic-v1" }, "human_review"));
    }
    if (!ignoredLine(raw, "PY-005") && /\bopen\s*\(/.test(raw)) {
      const edit = openEncodingEdit(context, index);
      if (edit) issues.push(issue(context, "PY-005", "error", index + 1,
        'Text open() lacks explicit encoding="utf-8".',
        { pattern: "open-without-encoding" }, "automatic", edit));
    }
    if (!ignoredLine(raw, "PY-005") && /\b(?:requests|httpx)\.(?:get|post|put|delete|patch|request)\s*\(/.test(raw) && !/\btimeout\s*=/.test(raw)) {
      issues.push(issue(context, "PY-005", "error", index + 1,
        "HTTP call lacks an explicit timeout policy.",
        { pattern: "http-without-timeout" }, "human_review"));
    }
  }

  for (const imported of moduleImports.imports) {
    if (imported.isFunctionScoped && !ignoredLine(lines[imported.line - 1] ?? "", "PY-002")) {
      issues.push(issue(context, "PY-002", "error", imported.line,
        `Function-scoped import "${imported.module}" can hide a module-cycle escape.`,
        { module: imported.module }, "ai_review"));
    }
  }

  const asyncRanges = moduleImports.symbols.filter((symbol) => symbol.kind.startsWith("async_"));
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index] ?? "";
    if (ignoredLine(raw, "PY-006")) continue;
    if (!asyncRanges.some((symbol) => lineNumber > symbol.line && lineNumber <= symbol.endLine)) continue;
    const match = /\btime\.sleep\s*\(/.exec(raw);
    if (match) {
      const start = offsetAt(source, lineNumber, 1) + match.index;
      issues.push(issue(context, "PY-006", "error", lineNumber,
        "Blocking time.sleep() inside async code freezes the event loop.",
        { pattern: "blocking-sleep" }, "automatic", {
          start,
          end: start + "time.sleep".length,
          replacement: "await asyncio.sleep",
          description: "Replace blocking sleep with awaited asyncio.sleep."
        }));
    }
    if (/\brequests\.(?:get|post|put|delete|patch|request)\s*\(/.test(raw)) {
      issues.push(issue(context, "PY-006", "error", lineNumber,
        "Blocking requests call inside async code needs an async HTTP client.",
        { pattern: "blocking-requests" }, "ai_review"));
    }
    if (/\bopen\s*\(/.test(raw)) {
      issues.push(issue(context, "PY-006", "warning", lineNumber,
        "Synchronous file I/O inside async code may block the event loop.",
        { pattern: "blocking-file-io" }, "ai_review"));
    }
  }

  if (/\basyncio\./.test(source)) {
    const edit = asyncioImportEdit(context);
    if (edit) {
      issues.push(issue(context, "PY-006", "error", 1,
        'asyncio usage lacks "import asyncio".',
        { pattern: "missing-asyncio-import" }, "automatic", edit));
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    if (ignoredLine(raw, "PY-007")) continue;
    if (/\b(?:Session|sessionmaker)\s*\(/.test(raw) && !/^\s*with\b/.test(raw)) {
      issues.push(issue(context, "PY-007", "error", index + 1,
        "ORM/session construction lacks an explicit lifecycle boundary.",
        { pattern: "session-without-context-manager" }, "ai_review"));
    }
    if (/^\s*(?:async\s+)?for\b/.test(raw)) {
      const body = lines.slice(index + 1, index + 8).filter((line) => line.trim().length > 0);
      if (body.some((line) => /\.(?:relationship|items|all|one|one_or_none|first)\s*\(/.test(line))) {
        issues.push(issue(context, "PY-007", "warning", index + 1,
          "Potential ORM lazy-load or query access inside a loop.",
          { pattern: "potential-n-plus-one" }, "ai_review"));
      }
    }
  }

  if (lines.length > 400 && !ignoredLine(lines[0] ?? "", "PY-008")) {
    issues.push(issue(context, "PY-008", "warning", 1,
      `File has ${lines.length} lines; split responsibilities before further AI edits.`,
      { lineCount: lines.length }, "ai_review"));
  }
  for (const symbol of moduleImports.symbols) {
    if (symbol.endLine - symbol.line + 1 > 50 && !ignoredLine(lines[symbol.line - 1] ?? "", "PY-008")) {
      issues.push(issue(context, "PY-008", "warning", symbol.line,
        `Function or method spans ${symbol.endLine - symbol.line + 1} lines.`,
        { symbol: symbol.name, lineCount: symbol.endLine - symbol.line + 1 }, "ai_review"));
    }
  }
  for (const parseError of moduleImports.parseErrors) {
    issues.push(issue(context, "PY-000", "error", 1, parseError, { pattern: "syntax-error" }, "ai_review"));
  }

  return issues.filter((item) => !(item.file === sourcePath && item.file.length === 0));
}

function patchFor(item: PythonScanIssue, unitIndex: number, targetFile: string, index: number): XrayPatch | undefined {
  if (!item.edit) return undefined;
  return {
    id: `${item.ruleId.toLowerCase()}-${index}`,
    signature: hash(`${item.ruleId}:${targetFile}:${item.edit.start}:${item.edit.end}:${item.edit.replacement}`),
    anomalyId: `${item.ruleId.toLowerCase()}-${hash(`${targetFile}:${item.line}:${item.message}`)}`,
    op: "replace_text",
    unitIndex,
    targetId: targetFile,
    arguments: {
      file: item.edit.filePath,
      start: item.edit.start,
      end: item.edit.end,
      replacement: item.edit.replacement
    },
    rationale: item.edit.description
  };
}

export async function scanPython(targetPath: string, options: PythonScanOptions = {}): Promise<ScanResult> {
  const absoluteTarget = path.resolve(targetPath);
  const target = await stat(absoluteTarget);
  const files = target.isDirectory()
    ? await collectPythonFiles(absoluteTarget, { maxFiles: options.maxFiles })
    : absoluteTarget.toLowerCase().endsWith(".py") ? [absoluteTarget] : [];
  const parsedFiles = await Promise.all(files.map(async (file) => ({ file, source: await readFile(file, "utf8") })));
  const hashValue = targetHash(parsedFiles);
  const anomalies: XrayAnomaly[] = [];
  const units: ArtifactUnit[] = [];

  for (let index = 0; index < parsedFiles.length; index += 1) {
    const item = parsedFiles[index];
    if (!item) continue;
    const moduleInfo = await parsePythonModule(target.isDirectory() ? absoluteTarget : path.dirname(absoluteTarget), item.file, item.source);
    const relative = path.relative(target.isDirectory() ? absoluteTarget : path.dirname(absoluteTarget), item.file).replace(/\\/g, "/");
    units.push({
      index,
      name: path.basename(item.file),
      hidden: false,
      sourcePath: item.file,
      shapes: [{
        id: `source:${relative}`,
        name: relative,
        kind: "text",
        unitIndex: index,
        box: { x: 0, y: 0, w: 1, h: 1 },
        metrics: { lines: moduleInfo.lineCount }
      }],
      metrics: { lines: moduleInfo.lineCount, bytes: Buffer.byteLength(item.source) }
    });
    const issues = anomaliesFor({ file: item.file, relative, unitIndex: index, source: item.source, lines: item.source.split("\n") }, relative, moduleInfo);
    issues.forEach((entry, issueIndex) => {
      const patch = patchFor(entry, index, item.file, issueIndex);
      anomalies.push({
        id: `${entry.ruleId.toLowerCase()}-${hash(`${item.file}:${entry.line}:${entry.message}`)}`,
        code: entry.ruleId,
        severity: entry.severity,
        unitIndex: index,
        targetIds: [item.file],
        message: entry.message,
        evidence: entry.evidence,
        location: { line: entry.line, column: entry.column },
        remediationHint: entry.repairable ? "Apply only the suggested bounded patch, then rescan." : "Regenerate or review the affected source; do not bypass the finding.",
        remediation: { strategy: entry.repairable ? "bounded-text-edit" : "source-regeneration", targetField: "source" },
        review: { disposition: entry.review, reason: entry.repairable ? "Repair is deterministic and bounded." : "The finding requires semantic review." },
        suggestedPatches: patch ? [patch] : undefined
      });
    });
  }

  return {
    schemaVersion: "1.0.0",
    scanId: `python-${hash(`${hashValue}:${Date.now()}`)}`,
    domain: "python",
    provider: "python-xray",
    targetPath: absoluteTarget,
    targetHash: hashValue,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: units.length,
      errorCount: anomalies.filter((entry) => entry.severity === "error").length,
      warningCount: anomalies.filter((entry) => entry.severity === "warning").length,
      infoCount: anomalies.filter((entry) => entry.severity === "info").length
    },
    units,
    anomalies
  };
}

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly, XrayPatch } from "@ai-in-the-loop/xray-core";
import { RustXrayAdapter } from "./adapter.js";
import type { RustDiagnostic, RustScanOptions, RustScanReport } from "./model.js";

function hash(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function anomalyId(targetPath: string, diagnostic: RustDiagnostic): string {
  return `${diagnostic.ruleId}-${hash(`${path.normalize(targetPath)}:${diagnostic.line}:${diagnostic.column}:${diagnostic.message}`).slice(0, 12)}`;
}

function patches(diagnostic: RustDiagnostic, id: string): XrayPatch[] | undefined {
  if (!diagnostic.fix?.edits.length) return undefined;
  return diagnostic.fix.edits.map((edit, index) => {
    const targetFile = edit.file ?? diagnostic.file;
    return {
      id: `${id}-patch-${index + 1}`,
      signature: `${targetFile}:${edit.startOffset}:${edit.endOffset}:${edit.newText}`,
      anomalyId: id,
      op: "replace-text",
      unitIndex: 0,
      targetId: targetFile,
      arguments: {
        file: targetFile,
        start: edit.startOffset,
        end: edit.endOffset,
        replacement: edit.newText
      },
      rationale: diagnostic.fix?.description ?? "Apply guarded Rust text repair"
    };
  });
}

function anomaly(targetPath: string, diagnostic: RustDiagnostic, unitIndex: number): XrayAnomaly {
  const id = anomalyId(targetPath, diagnostic);
  return {
    id,
    code: diagnostic.ruleId,
    severity: diagnostic.severity,
    unitIndex,
    targetIds: [diagnostic.file],
    message: diagnostic.message,
    evidence: {
      file: diagnostic.file,
      hint: diagnostic.hint
    },
    location: {
      line: diagnostic.line,
      column: diagnostic.column + 1,
      endLine: diagnostic.endLine,
      endColumn: diagnostic.endColumn + 1
    },
    remediationHint: diagnostic.hint,
    suggestedPatches: patches(diagnostic, id)
  };
}

async function targetHash(targetPath: string, report: RustScanReport): Promise<string> {
  try {
    const information = await stat(targetPath);
    if (information.isFile()) return hash(await readFile(targetPath));
  } catch {
    // Fall through to a stable report hash for a missing or directory target.
  }
  const files = [...new Set(report.diagnostics.map((diagnostic) => path.normalize(diagnostic.file)))].sort();
  return hash(JSON.stringify({ targetPath: path.resolve(targetPath), files, diagnostics: report.diagnostics }));
}

export async function normalizeRustReport(targetPath: string, report: RustScanReport): Promise<ScanResult> {
  const files = [...new Set(report.diagnostics.map((diagnostic) => path.normalize(diagnostic.file)))].sort();
  const resolvedTarget = path.resolve(targetPath);
  if (files.length === 0 && (await stat(resolvedTarget).then((item) => item.isFile(), () => false))) files.push(resolvedTarget);
  const units: ArtifactUnit[] = files.map((file, index) => ({
    index,
    name: path.basename(file),
    hidden: false,
    sourcePath: file,
    shapes: []
  }));
  const unitByFile = new Map(files.map((file, index) => [file, index]));
  const anomalies = report.diagnostics.map((diagnostic) => anomaly(targetPath, diagnostic, unitByFile.get(path.normalize(diagnostic.file)) ?? 0));
  const digest = await targetHash(targetPath, report);
  return {
    schemaVersion: "1.0.0",
    scanId: hash(`${digest}:${report.version}`).slice(0, 24),
    domain: "rust-source",
    provider: "rust-xray",
    targetPath: resolvedTarget,
    targetHash: digest,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: report.filesScanned,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units,
    anomalies
  };
}

export interface RustScanSnapshot {
  scan: ScanResult;
  report: RustScanReport;
}

export async function scanRust(
  targetPath: string,
  options: RustScanOptions = {},
  extensionRoot?: string
): Promise<RustScanSnapshot> {
  const adapter = new RustXrayAdapter(extensionRoot, options.binaryPath);
  const report = await adapter.scan(targetPath, options);
  return { report, scan: await normalizeRustReport(targetPath, report) };
}

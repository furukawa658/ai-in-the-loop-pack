import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArtifactShape, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { OcrXrayRunner } from "./runner.js";
import type { NativeScanReport } from "./types.js";

export interface ScanOptions { binaryPath?: string; pages?: string; expectTexts?: string[]; extensionRoot?: string; signal?: AbortSignal }
export interface OcrScanSnapshot { scan: ScanResult; reports: NativeScanReport[] }

export function redactSensitiveReport(report: NativeScanReport): NativeScanReport {
  const sensitiveTexts = Array.from(new Set(report.sensitive_matches.map((match) => match.text).filter(Boolean)))
    .sort((left, right) => right.length - left.length);
  const redact = (value: string): string => sensitiveTexts.reduce(
    (current, sensitive) => current.split(sensitive).join("[REDACTED]"),
    value
  );
  return {
    ...report,
    raw_text: redact(report.raw_text),
    corrected_text: redact(report.corrected_text),
    markdown: redact(report.markdown)
  };
}

function anomaly(
  id: string,
  code: string,
  severity: XrayAnomaly["severity"],
  unitIndex: number,
  target: string,
  message: string,
  evidence: XrayAnomaly["evidence"],
  region?: XrayAnomaly["region"]
): XrayAnomaly {
  return { id, code, severity, unitIndex, targetIds: [target], message, evidence, region };
}

function box(value: { x: number; y: number; width: number; height: number }): XrayAnomaly["region"] {
  return { x: value.x, y: value.y, w: value.width, h: value.height };
}

export async function scanVisualTarget(targetPath: string, options: ScanOptions = {}, workspaceRoot = process.cwd()): Promise<OcrScanSnapshot> {
  const target = path.resolve(targetPath);
  const runner = new OcrXrayRunner({ binaryPath: options.binaryPath, extensionRoot: options.extensionRoot });
  const reports = (await runner.scan(target, workspaceRoot, options.pages, options.signal)).map(redactSensitiveReport);
  const targetHash = createHash("sha256").update(readFileSync(target)).digest("hex");
  const anomalies: XrayAnomaly[] = [];
  const units = reports.map((report, index) => {
    const unitTarget = report.file;
    const sensitiveTexts = new Set(report.sensitive_matches.map((match) => match.text));
    const shapes: ArtifactShape[] = report.words.map((word, wordIndex) => {
      const isSensitive = sensitiveTexts.has(word.text) || report.sensitive_matches.some((match) =>
        word.bbox.x >= match.bbox.x && word.bbox.y >= match.bbox.y
        && word.bbox.x + word.bbox.width <= match.bbox.x + match.bbox.width
        && word.bbox.y + word.bbox.height <= match.bbox.y + match.bbox.height
      );
      const text = isSensitive ? "[REDACTED]" : word.text;
      return {
        id: `word-${index}-${wordIndex}`,
        name: text,
        kind: "text",
        unitIndex: index,
        box: { x: word.bbox.x, y: word.bbox.y, w: word.bbox.width, h: word.bbox.height },
        text
      };
    });
    for (const match of report.sensitive_matches) {
      anomalies.push(anomaly(`ocr-003-${index}-${anomalies.length}`, "OCR-003", "error", index, unitTarget,
        `Sensitive ${match.kind} text detected in a visual asset. Create a separate redacted copy.`,
        { kind: match.kind, text: "[REDACTED]" }, box(match.bbox)));
    }
    for (const correction of report.corrections) {
      anomalies.push(anomaly(`ocr-005-${index}-${anomalies.length}`, "OCR-005", "warning", index, unitTarget,
        `Domain term mismatch: '${correction.original}' -> '${correction.corrected}'.`,
        { original: correction.original, corrected: correction.corrected, visualDistance: correction.distance,
          sourceFile: correction.source_file, lineNumber: correction.line_number }, box(correction.bbox)));
    }
    for (const warning of report.table_warnings) {
      anomalies.push(anomaly(`ocr-007-${index}-${anomalies.length}`, "OCR-007", "warning", index, unitTarget,
        warning.message, { tableCount: 1 }, box(warning.bbox)));
    }
    for (const word of report.words) {
      if (word.text.includes("\uFFFD") || /[|¦^~]{2,}/.test(word.text)) {
        anomalies.push(anomaly(`ocr-001-${index}-${anomalies.length}`, "OCR-001", "warning", index, unitTarget,
          `OCR produced likely garbled characters in '${word.text}'.`, { text: word.text }, box(word.bbox)));
      }
    }
    const groundedTerms = new Set(report.context_annotations.map((item) => item.term));
    for (const identifier of Array.from(new Set(report.raw_text.match(/\b[A-Z]{2,}(?:_[A-Z0-9]+){1,}\b/g) ?? []))) {
      if (!groundedTerms.has(identifier)) {
        anomalies.push(anomaly(`ocr-006-${index}-${anomalies.length}`, "OCR-006", "info", index, unitTarget,
          `No repository definition was found for OCR identifier '${identifier}'.`, { identifier }));
      }
    }
    for (const expected of options.expectTexts ?? []) {
      if (!report.corrected_text.includes(expected)) {
        anomalies.push(anomaly(`ocr-004-${index}-${anomalies.length}`, "OCR-004", "error", index, unitTarget,
          `Expected text '${expected}' was not found.`, { expectedText: expected }));
      }
    }
    return {
      index,
      name: report.page_number ? `Page ${report.page_number}` : path.basename(target),
      hidden: false,
      sourcePath: unitTarget,
      shapes,
      metrics: {
        pageNumber: report.page_number ?? 1,
        totalPages: report.total_pages ?? 1,
        wordCount: report.words.length,
        correctionCount: report.corrections.length
      }
    };
  });

  const sourceSidecar = `${target}.ocr.md`;
  if (!existsSync(sourceSidecar)) {
    anomalies.push(anomaly(`ocr-002-${randomUUID()}`, "OCR-002", "info", 0, target,
      "Visual asset has no searchable .ocr.md sidecar.", { sidecarPath: sourceSidecar }));
  }

  const summary = {
    targetCount: units.length,
    errorCount: anomalies.filter((item) => item.severity === "error").length,
    warningCount: anomalies.filter((item) => item.severity === "warning").length,
    infoCount: anomalies.filter((item) => item.severity === "info").length
  };
  return {
    reports,
    scan: {
      schemaVersion: "1.0.0",
      scanId: randomUUID(),
      domain: "ocr",
      provider: "OCR-X-RAY",
      targetPath: target,
      targetHash,
      scannedAt: new Date().toISOString(),
      summary,
      units,
      anomalies
    }
  };
}

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";
import { scanOpenApiContent } from "./scanner.js";
import type { OpenApiScanOptions } from "./types.js";

const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

export interface OpenApiProjectScanResult extends ScanResult {
  scannedFiles: string[];
}

function pointerValue(document: Record<string, unknown>, pointer: string): unknown {
  if (!pointer || pointer === "#") return document;
  const clean = pointer.startsWith("#/") ? pointer.slice(2) : pointer.replace(/^#/, "").replace(/^\//, "");
  let current: unknown = document;
  for (const raw of clean.split("/")) {
    const segment = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!current || typeof current !== "object" || Array.isArray(current) || !(segment in current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function collectExternalRefs(value: unknown, trail: Array<string | number> = [], output: Array<{ value: string; path: Array<string | number> }> = []): Array<{ value: string; path: Array<string | number> }> {
  if (!value || typeof value !== "object") return output;
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectExternalRefs(item, [...trail, index], output));
    return output;
  }
  const object = value as Record<string, unknown>;
  if (typeof object.$ref === "string" && !object.$ref.startsWith("#")) output.push({ value: object.$ref, path: trail });
  Object.entries(object).forEach(([key, child]) => collectExternalRefs(child, [...trail, key], output));
  return output;
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function issue(filePath: string, message: string, severity: "error" | "warning", evidence: Record<string, string | number | boolean | null>, unitIndex = 0): XrayAnomaly {
  return {
    id: `openapi-oapi-013-${unitIndex}-${path.basename(filePath)}-${message.slice(0, 24)}`,
    code: "OAPI-013",
    severity,
    unitIndex,
    targetIds: [filePath],
    message,
    evidence: { file: filePath, ...evidence },
    location: { line: 1, column: 1 },
    remediationHint: "Correct the external reference target or JSON Pointer, then rescan the project."
  };
}

export async function scanOpenApiProject(entryFile: string, options: OpenApiScanOptions = {}): Promise<OpenApiProjectScanResult> {
  const entry = path.resolve(entryFile);
  const root = path.dirname(entry);
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const visited = new Map<string, { source: string; root: Record<string, unknown> }>();
  const reports: ScanResult[] = [];
  const crossFileIssues: XrayAnomaly[] = [];
  let truncated = false;

  const visit = async (filePath: string, chain: string[]): Promise<void> => {
    if (visited.has(filePath)) return;
    if (visited.size >= maxFiles) {
      truncated = true;
      return;
    }
    let source: string;
    try {
      const bytes = await readFile(filePath);
      if (bytes.byteLength > maxBytes) throw new Error(`file exceeds the ${maxBytes}-byte limit`);
      source = bytes.toString("utf8");
    } catch (error: unknown) {
      crossFileIssues.push(issue(filePath, `External reference cannot be read: ${error instanceof Error ? error.message : String(error)}.`, "error", { referencedFrom: chain.at(-1) ?? "" }, reports.length));
      return;
    }

    let parsed: ReturnType<typeof parseOpenApi>;
    try {
      parsed = parseOpenApi(filePath, source);
    } catch (error: unknown) {
      const report = scanOpenApiContent(filePath, source).result;
      reports.push(report);
      visited.set(filePath, { source, root: {} });
      crossFileIssues.push(issue(filePath, error instanceof Error ? error.message : String(error), "error", { parseFailure: true }, reports.length - 1));
      return;
    }
    visited.set(filePath, { source, root: parsed.root });
    const report = scanOpenApiContent(filePath, source).result;
    if (filePath !== entry) report.anomalies = report.anomalies.filter((anomaly) => anomaly.code !== "OAPI-000");
    report.summary.errorCount = report.anomalies.filter((anomaly) => anomaly.severity === "error").length;
    report.summary.warningCount = report.anomalies.filter((anomaly) => anomaly.severity === "warning").length;
    report.summary.infoCount = report.anomalies.filter((anomaly) => anomaly.severity === "info").length;
    reports.push(report);
    const currentUnit = reports.length - 1;

    for (const reference of collectExternalRefs(parsed.root)) {
      if (/^(?:https?:|data:)/i.test(reference.value)) continue;
      const [relativeFile = "", pointer = ""] = reference.value.split("#", 2);
      const target = path.resolve(path.dirname(filePath), relativeFile || path.basename(filePath));
      if (!isInside(root, target)) {
        crossFileIssues.push(issue(filePath, `External reference "${reference.value}" escapes the project root.`, "error", { projectRoot: root, target }, currentUnit));
        continue;
      }
      const targetKey = `${target}#${pointer}`;
      if (chain.includes(targetKey)) {
        crossFileIssues.push(issue(filePath, `Cross-file circular $ref detected: ${[...chain, targetKey].join(" -> ")}.`, "warning", { reference: reference.value }, currentUnit));
        continue;
      }
      try {
        const bytes = await readFile(target);
        const targetSource = bytes.toString("utf8");
        const targetDocument = parseOpenApi(target, targetSource).root;
        if (pointerValue(targetDocument, `#${pointer}`) === undefined) {
          crossFileIssues.push(issue(filePath, `JSON Pointer "#${pointer}" is missing in external reference "${reference.value}".`, "error", { reference: reference.value, target }, currentUnit));
          continue;
        }
        await visit(target, [...chain, targetKey]);
      } catch (error: unknown) {
        crossFileIssues.push(issue(filePath, `Broken external reference "${reference.value}": ${error instanceof Error ? error.message : String(error)}.`, "error", { reference: reference.value, target }, currentUnit));
      }
    }
  };

  await visit(entry, [`${entry}#`]);
  if (truncated) crossFileIssues.push(issue(entry, `Project scan was truncated at the ${maxFiles}-file limit.`, "warning", { maxFiles, scannedCount: reports.length }));

  const units = reports.flatMap((report, unitIndex) => report.units.map((unit) => ({ ...unit, index: unitIndex })));
  const anomalies = reports.flatMap((report, reportIndex) => report.anomalies.map((anomaly) => ({ ...anomaly, unitIndex: reportIndex }))).concat(crossFileIssues);
  return {
    schemaVersion: "1.0.0",
    scanId: reports[0]?.scanId ?? `openapi-project-${Date.now()}`,
    domain: "openapi-project",
    provider: "OPENAPI-X-RAY",
    targetPath: entry,
    targetHash: reports.map((report) => report.targetHash).join(":"),
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: reports.length,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units,
    anomalies,
    scannedFiles: [...visited.keys()]
  };
}

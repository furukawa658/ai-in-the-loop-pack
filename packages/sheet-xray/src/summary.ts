import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export const RESPONSE_LIMIT_BYTES = 48_000;
const MAX_UNITS = 50;
const SEVERITY_ORDER = ["error", "warning", "info"];

let reportDirectory: Promise<string> | undefined;

export function defaultReportDirectory(): Promise<string> {
  reportDirectory ??= mkdtemp(path.join(os.tmpdir(), "sheet-xray-report-"));
  return reportDirectory;
}

/** Saves every finding without the per-cell shapes; never overwrites an existing file. */
export async function saveReport(report: ScanResult, reportPath?: string): Promise<string> {
  const target = path.resolve(reportPath ?? path.join(await defaultReportDirectory(), `${report.scanId}.json`));
  if (path.extname(target).toLowerCase() !== ".json") throw new Error("reportPath must end with .json.");
  await mkdir(path.dirname(target), { recursive: true });
  const compact = { ...report, units: report.units.map((unit) => ({ ...unit, shapes: [] })) };
  await writeFile(target, `${JSON.stringify(compact, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  return target;
}

export function findingCounts(report: ScanResult): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const anomaly of report.anomalies) counts[anomaly.code] = (counts[anomaly.code] ?? 0) + 1;
  return counts;
}

function clip(value: unknown): unknown {
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 10).map(clip);
  return value;
}

// Errors first; within a severity, alternate codes so one noisy rule cannot hide the others.
function prioritized(anomalies: XrayAnomaly[]): XrayAnomaly[] {
  const seen = new Map<string, number>();
  return anomalies
    .map((anomaly, order) => {
      const turn = seen.get(anomaly.code) ?? 0;
      seen.set(anomaly.code, turn + 1);
      return { anomaly, order, turn };
    })
    .sort((left, right) => SEVERITY_ORDER.indexOf(left.anomaly.severity) - SEVERITY_ORDER.indexOf(right.anomaly.severity)
      || left.turn - right.turn
      || left.order - right.order)
    .map((entry) => entry.anomaly);
}

function responseLineLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text: JSON.stringify(value) }] }
  }), "utf8");
}

export function fitsMcpResponse(value: unknown, limit = RESPONSE_LIMIT_BYTES): boolean {
  return responseLineLength(value) <= limit;
}

export function summarizeScan(report: ScanResult, reportPath: string, limit = RESPONSE_LIMIT_BYTES) {
  const anomalies: unknown[] = [];
  const response = {
    schemaVersion: report.schemaVersion,
    scanId: report.scanId,
    domain: report.domain,
    provider: report.provider,
    targetPath: report.targetPath,
    targetHash: report.targetHash,
    scannedAt: report.scannedAt,
    summary: report.summary,
    reportPath,
    findingCounts: findingCounts(report),
    units: report.units.slice(0, MAX_UNITS)
      .map((unit) => ({ index: unit.index, name: unit.name, hidden: unit.hidden, cellCount: unit.shapes.length })),
    omittedUnitCount: Math.max(0, report.units.length - MAX_UNITS),
    omittedAnomalyCount: report.anomalies.length,
    anomalies
  };
  for (const anomaly of prioritized(report.anomalies)) {
    const message = clip(anomaly.message);
    const evidence = Object.fromEntries(Object.entries(anomaly.evidence).map(([key, value]) => [key, clip(value)]));
    const truncatedFields = [
      ...(message !== anomaly.message ? ["message"] : []),
      ...Object.entries(evidence)
        .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(anomaly.evidence[key]))
        .map(([key]) => `evidence.${key}`)
    ];
    const slim = {
      ...anomaly,
      targetIds: anomaly.targetIds.slice(0, 10),
      message,
      evidence,
      ...(truncatedFields.length > 0 ? { truncatedFields } : {})
    };
    anomalies.push(slim);
    if (!fitsMcpResponse(response, limit)) {
      anomalies.pop();
      break;
    }
  }
  response.omittedAnomalyCount = report.anomalies.length - anomalies.length;
  return response;
}

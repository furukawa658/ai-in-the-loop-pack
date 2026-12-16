import type { ArtifactShape, DiffResult, ScanResult, XrayAnomaly, XrayPatch } from "@ai-in-the-loop/xray-core";
import { computeTextHash } from "./brand.js";

export type Detail = "summary" | "anomalies" | "full";

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;
const TEXT_LIMIT = 80;

export function parseDetail(value: unknown): Detail {
  return value === "anomalies" || value === "full" ? value : "summary";
}

export function compactJson(value: unknown): string {
  return JSON.stringify(value);
}

function briefAnomaly(anomaly: XrayAnomaly): Record<string, unknown> {
  return {
    id: anomaly.id,
    code: anomaly.code,
    severity: anomaly.severity,
    slide: anomaly.unitIndex,
    targets: anomaly.targetIds,
    message: anomaly.message,
    ...(anomaly.remediationHint ? { hint: anomaly.remediationHint } : {})
  };
}

function detailedAnomaly(anomaly: XrayAnomaly): Record<string, unknown> {
  return {
    ...briefAnomaly(anomaly),
    evidence: anomaly.evidence,
    ...(anomaly.region ? { region: anomaly.region } : {}),
    ...(anomaly.location ? { location: anomaly.location } : {}),
    ...(anomaly.remediation ? { remediation: anomaly.remediation } : {})
  };
}

function sortAnomalies(anomalies: XrayAnomaly[]): XrayAnomaly[] {
  return [...anomalies].sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.unitIndex - b.unitIndex || a.id.localeCompare(b.id)
  );
}

function countBy(anomalies: XrayAnomaly[], key: (anomaly: XrayAnomaly) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const anomaly of anomalies) {
    const name = key(anomaly);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

export function compactScan(
  result: ScanResult,
  options: { detail: Detail; maxAnomalies: number; reportPath?: string }
): unknown {
  if (options.detail === "full") {
    return { ...result, reportPath: options.reportPath };
  }
  const sorted = sortAnomalies(result.anomalies);
  const shown = sorted.slice(0, options.maxAnomalies);
  const map = options.detail === "anomalies" ? detailedAnomaly : briefAnomaly;
  const profile = (result as ScanResult & { profile?: string }).profile;
  const configHash = (result as ScanResult & { configHash?: string }).configHash;
  const configPath = (result as ScanResult & { configPath?: string | null }).configPath;
  const slideCount = result.units.length;
  return {
    scanId: result.scanId,
    targetPath: result.targetPath,
    targetHash: result.targetHash,
    ...(profile ? { profile } : {}),
    ...(configHash ? { configHash } : {}),
    ...(configPath ? { configPath } : {}),
    summary: result.summary,
    slides: slideCount,
    ...(result.canvas ? { canvas: result.canvas } : {}),
    byCode: countBy(result.anomalies, (anomaly) => anomaly.code),
    bySlide: countBy(result.anomalies, (anomaly) => String(anomaly.unitIndex)),
    anomalies: shown.map(map),
    omittedAnomalies: sorted.length - shown.length,
    ...(options.reportPath ? { reportPath: options.reportPath } : {}),
    next: nextSteps(result, options.reportPath)
  };
}

function nextSteps(result: ScanResult, reportPath?: string): string[] {
  if (result.anomalies.length === 0) {
    return ["No anomalies. Stop."];
  }
  const steps = [
    "slidex_get_shapes {reportPath, slide} for geometry and text of the affected slide.",
    "slidex_plan_patch {reportPath} drafts safe-margin moves; other fixes use slidex_apply_patch {patches}."
  ];
  if (!reportPath) {
    steps.unshift("Re-run with a reportPath to enable follow-up tools.");
  }
  return steps;
}

function briefShape(shape: ArtifactShape): Record<string, unknown> {
  const text = shape.text && shape.text.length > TEXT_LIMIT ? `${shape.text.slice(0, TEXT_LIMIT)}…` : shape.text;
  const metrics = shape.metrics
    ? Object.fromEntries(Object.entries(shape.metrics).filter(([name]) => !/^(local|group)/.test(name)))
    : undefined;
  return {
    id: shape.id,
    name: shape.name,
    kind: shape.kind,
    box: shape.box,
    ...(text ? { text } : {}),
    ...(shape.text ? { textHash: computeTextHash(shape.text) } : {}),
    ...(shape.groupPath?.length ? { groupPath: shape.groupPath } : {}),
    ...(metrics && Object.keys(metrics).length ? { metrics } : {})
  };
}

export function selectShapes(
  result: ScanResult,
  slide: number,
  options: { targetIds?: string[]; limit: number }
): unknown {
  const unit = result.units.find((candidate) => candidate.index === slide);
  if (!unit) {
    throw new Error(`Slide ${slide} not found. Available: ${result.units.map((candidate) => candidate.index).join(", ")}.`);
  }
  const wanted = options.targetIds?.length ? new Set(options.targetIds) : undefined;
  const matched = wanted ? unit.shapes.filter((shape) => wanted.has(shape.id)) : unit.shapes;
  const shown = matched.slice(0, options.limit);
  return {
    slide: unit.index,
    name: unit.name,
    hidden: unit.hidden,
    shapeCount: unit.shapes.length,
    shapes: shown.map(briefShape),
    omittedShapes: matched.length - shown.length
  };
}

function briefAnomalyRef(anomaly: XrayAnomaly): Record<string, unknown> {
  return { id: anomaly.id, code: anomaly.code, severity: anomaly.severity, slide: anomaly.unitIndex, targets: anomaly.targetIds };
}

export function compactDiff(diff: DiffResult): unknown {
  return {
    baseScanId: diff.baseScanId,
    targetScanId: diff.targetScanId,
    rollbackRecommended: diff.rollbackRecommended,
    reason: diff.reason,
    counts: { resolved: diff.resolved.length, persisted: diff.persisted.length, regressed: diff.regressed.length },
    resolved: diff.resolved.map(briefAnomalyRef),
    persisted: diff.persisted.map(briefAnomalyRef),
    regressed: diff.regressed.map(briefAnomaly)
  };
}

interface ApplyLike {
  diff?: DiffResult;
  verificationScan?: ScanResult;
  [key: string]: unknown;
}

export function compactLifecycle(result: ApplyLike, extra: Record<string, unknown>): unknown {
  const { diff, verificationScan, ...rest } = result;
  return {
    ...rest,
    ...(diff ? { diff: compactDiff(diff) } : {}),
    ...(verificationScan
      ? { verification: compactScan(verificationScan, { detail: "summary", maxAnomalies: 20 }) }
      : {}),
    ...extra
  };
}

export interface InlinePatch {
  op: string;
  unitIndex: number;
  targetId: string;
  arguments: Record<string, unknown>;
  anomalyId?: string;
  rationale?: string;
}

export function buildPatches(scan: ScanResult, inline: InlinePatch[]): XrayPatch[] {
  return inline.map((patch, index) => ({
    id: `patch-${index + 1}`,
    signature: `${patch.op}:${scan.targetHash}:${patch.unitIndex}:${patch.targetId}${
      ["replace_text", "replace_font_family"].includes(patch.op)
        ? `:${JSON.stringify(patch.arguments)}`
        : ""
    }`,
    anomalyId: patch.anomalyId ?? "",
    op: patch.op,
    unitIndex: patch.unitIndex,
    targetId: patch.targetId,
    arguments: patch.arguments,
    rationale: patch.rationale ?? "Agent-authored bounded patch."
  }));
}

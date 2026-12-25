import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactShape, ArtifactUnit, ScanResult, XrayAnomaly, XrayPatch } from "@ai-in-the-loop/xray-core";
import { strFromU8, unzipSync } from "fflate";
import type { SafeMargin } from "./config.js";
import { decorationElements, unscannedElements, type Box, type PackageFiles, type UnscannedElement } from "./ooxml.js";
import { applySlidePatchSet, createRepairPatchSet } from "./patch.js";
import type { SlidexScanResult } from "./scanner.js";

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FindingSummary {
  code: string;
  severity: XrayAnomaly["severity"];
  targetIds: string[];
  message: string;
}

export interface RepairReport {
  schemaVersion: "1.0.0";
  status: "applied" | "rolled_back" | "rejected" | "failed";
  verdict: "passed" | "failed";
  reason: string;
  original: { path: string; sha256: string; unchanged: boolean };
  output: { path: string; sha256: string } | null;
  slide: number;
  shapeIds: string[];
  finding: FindingSummary;
  operations: Array<Pick<XrayPatch, "op" | "targetId" | "arguments">>;
  targetResolved: boolean;
  nearby: { resolved: FindingSummary[]; persisted: FindingSummary[]; regressed: FindingSummary[] };
  unexpectedChanges: string[];
  unverified: string[];
  region: Region;
  images: { kind: "geometry-schematic"; before: string; after: string };
}

export interface RepairPreview {
  report: RepairReport;
  reportPath: string;
  beforeSvg: string;
  afterSvg: string;
}

export function isPreviewable(scan: ScanResult, anomalyId: string): boolean {
  try {
    createRepairPatchSet(scan, anomalyId);
    return true;
  } catch {
    return false;
  }
}

export function findDiagnosticAnomalies(
  scan: ScanResult,
  diagnostic: { source?: string; message: string }
): XrayAnomaly[] {
  if (diagnostic.source !== "SLIDEX-RAY") {
    return [];
  }
  return scan.anomalies.filter((anomaly) => diagnostic.message === `[${anomaly.code}] ${anomaly.message}`
    && isPreviewable(scan, anomaly.id));
}

export function previewRegion(boxes: Region[]): Region {
  const axis = (start: (box: Region) => number, size: (box: Region) => number, padding: number) => {
    const low = Math.min(...boxes.map(start));
    const high = Math.max(...boxes.map((box) => start(box) + size(box)));
    const boundLow = Math.min(0, low);
    const boundHigh = Math.max(1, high);
    const length = Math.min(boundHigh - boundLow, Math.max(0.2, high - low + padding * 2));
    const offset = Math.min(boundHigh - length, Math.max(boundLow, (low + high) / 2 - length / 2));
    return { offset, length };
  };
  const extent = Math.max(...boxes.map((box) => Math.max(box.w, box.h)));
  const padding = Math.min(0.1, Math.max(0.05, extent * 0.25));
  const horizontal = axis((box) => box.x, (box) => box.w, padding);
  const vertical = axis((box) => box.y, (box) => box.h, padding);
  return { x: horizontal.offset, y: vertical.offset, w: horizontal.length, h: vertical.length };
}

function touches(left: Region, right: Region): boolean {
  return left.x <= right.x + right.w && right.x <= left.x + left.w
    && left.y <= right.y + right.h && right.y <= left.y + left.h;
}

function escapeXml(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shapeLabel(shape: ArtifactShape): string[] {
  const metrics = shape.metrics ?? {};
  if (metrics.isTable === true) {
    return [
      `[table] ${shape.name}`,
      `borders: ${String(metrics.visibleVerticalBorders ?? 0)} vertical, ${String(metrics.visibleHorizontalBorders ?? 0)} horizontal`,
      `alignment mismatches: ${String(metrics.tableAlignmentMismatchCount ?? 0)}`
    ];
  }
  if (metrics.isChart === true) {
    return [
      `[chart] ${shape.name}`,
      `axis minimum: ${String(metrics.chartMinimumScale ?? "auto")}, gridlines: ${String(metrics.chartGridlineCount ?? 0)}`,
      `border: ${metrics.chartHasBorder === true ? "yes" : "no"}`
    ];
  }
  return (shape.text ?? "").split("\n");
}

export function renderRegionSvg(
  unit: ArtifactUnit,
  region: Region,
  targetIds: string[],
  canvas: { width: number; height: number },
  safeMargin: SafeMargin,
  others: UnscannedElement[] = []
): string {
  const scale = Math.min(480 / (region.w * canvas.width), 480 / (region.h * canvas.height));
  const px = (value: number) => Math.round((value - region.x) * canvas.width * scale * 10) / 10;
  const py = (value: number) => Math.round((value - region.y) * canvas.height * scale * 10) / 10;
  const lengthX = (value: number) => Math.round(value * canvas.width * scale * 10) / 10;
  const lengthY = (value: number) => Math.round(value * canvas.height * scale * 10) / 10;
  const rect = (box: Region, attributes: string) =>
    `<rect x="${px(box.x)}" y="${py(box.y)}" width="${lengthX(box.w)}" height="${lengthY(box.h)}" ${attributes}/>`;
  const width = lengthX(region.w);
  const height = lengthY(region.h);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#d1d5db"/>`,
    rect({ x: 0, y: 0, w: 1, h: 1 }, `fill="#ffffff"`),
    rect({
      x: safeMargin.left,
      y: safeMargin.top,
      w: 1 - safeMargin.left - safeMargin.right,
      h: 1 - safeMargin.top - safeMargin.bottom
    }, `fill="none" stroke="#60a5fa" stroke-dasharray="6 4"`)
  ];
  for (const shape of unit.shapes.filter((candidate) => touches(candidate.box, region))) {
    const metrics = shape.metrics ?? {};
    const box = shape.box;
    if (metrics.isConnector === true) {
      parts.push(`<line x1="${px(box.x)}" y1="${py(box.y)}" x2="${px(box.x + box.w)}" y2="${py(box.y + box.h)}" stroke="#475569"/>`);
      continue;
    }
    if (metrics.hasShadow === true) {
      parts.push(rect({ ...box, x: box.x + 0.006, y: box.y + 0.008 }, `fill="#000000" fill-opacity="0.25"`));
    }
    if (metrics.hasGlow === true) {
      parts.push(rect(box, `fill="none" stroke="#22c55e" stroke-width="8" stroke-opacity="0.4"`));
    }
    const fill = metrics.hasVisibleFill === true ? "#e2e8f0" : "none";
    const stroke = metrics.hasVisibleLine === true ? `stroke="#334155"` : `stroke="#94a3b8" stroke-dasharray="2 3"`;
    parts.push(rect(box, `fill="${fill}" ${stroke}`));
    if (metrics.hasBevel === true) {
      parts.push(rect({ x: box.x + box.w * 0.04, y: box.y + box.h * 0.08, w: box.w * 0.92, h: box.h * 0.84 }, `fill="none" stroke="#ffffff" stroke-width="3"`));
    }
    const fontSize = Math.max(5, Number(metrics.fontSizePt ?? 12) * 12_700 * scale);
    const fontNames = Array.isArray(metrics.fontNames) ? metrics.fontNames : [];
    const font = fontNames.find((name): name is string => typeof name === "string" && !name.startsWith("+")) ?? "sans-serif";
    const charactersPerLine = Math.max(1, Math.floor(lengthX(box.w) / (fontSize * 0.6)));
    const lines = shapeLabel(shape)
      .flatMap((line) => line.match(new RegExp(`.{1,${charactersPerLine}}`, "gu")) ?? [])
      .slice(0, 12);
    if (lines.length > 0) {
      parts.push(`<svg x="${px(box.x)}" y="${py(box.y)}" width="${lengthX(box.w)}" height="${lengthY(box.h)}" overflow="hidden">`,
        `<text font-family="${escapeXml(font)}" font-size="${Math.round(fontSize * 10) / 10}" fill="#111827">`,
        ...lines.map((line, index) => `<tspan x="2" y="${Math.round((index + 1) * fontSize * 1.15 * 10) / 10}">${escapeXml(line)}</tspan>`),
        "</text></svg>");
    }
  }
  for (const element of others) {
    if (element.box && touches(element.box, region)) {
      parts.push(rect(element.box, `fill="#fef3c7" fill-opacity="0.5" stroke="#b45309" stroke-dasharray="4 2"`),
        `<text x="${px(element.box.x) + 2}" y="${py(element.box.y) + 10}" font-size="9" fill="#78350f">${escapeXml(`[${element.kind}] ${element.name}`)}</text>`);
    }
  }
  for (const shape of unit.shapes.filter((candidate) => targetIds.includes(candidate.id))) {
    parts.push(rect(shape.box, `fill="none" stroke="#dc2626" stroke-width="3"`));
  }
  parts.push("</svg>");
  return parts.join("");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
      : entry);
}

function withoutElements(xml: string, targetIds: string[]): string {
  const rawIds = new Set(targetIds.map((id) => id.match(/-sh(.+)$/u)?.[1]));
  return xml.replace(/<p:(sp|cxnSp|graphicFrame|pic)\b[^>]*>[\s\S]*?<\/p:\1>/g, (element) =>
    rawIds.has(element.match(/<p:cNvPr\b[^>]*\bid="(\d+)"/u)?.[1]) ? "" : element);
}

function unexpectedChanges(
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
  before: ScanResult,
  after: ScanResult,
  targetIds: string[],
  slidePart: string,
  chartPart: string | undefined
): string[] {
  const changes: string[] = [];
  const beforeFiles = unzipSync(beforeBytes) as Record<string, Uint8Array>;
  const afterFiles = unzipSync(afterBytes) as Record<string, Uint8Array>;
  for (const name of new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])) {
    const left = beforeFiles[name];
    const right = afterFiles[name];
    if (left && right && Buffer.from(left).equals(Buffer.from(right))) {
      continue;
    }
    if (name === chartPart) {
      continue;
    }
    if (name !== slidePart || !left || !right
      || withoutElements(strFromU8(left), targetIds) !== withoutElements(strFromU8(right), targetIds)) {
      changes.push(name);
    }
  }
  const snapshot = (scan: ScanResult) => new Map(scan.units.flatMap((unit) => unit.shapes
    .filter((shape) => !targetIds.includes(shape.id))
    .map((shape) => [shape.id, stableJson({ box: shape.box, text: shape.text, metrics: shape.metrics })] as const)));
  const beforeShapes = snapshot(before);
  const afterShapes = snapshot(after);
  for (const id of new Set([...beforeShapes.keys(), ...afterShapes.keys()])) {
    if (beforeShapes.get(id) !== afterShapes.get(id)) {
      changes.push(id);
    }
  }
  return changes;
}

function covers(left: Box, right: Box): boolean {
  return left.x < right.x + right.w && right.x < left.x + left.w
    && left.y < right.y + right.h && right.y < left.y + left.h;
}

function overlapArea(left: Box, right: Box): number {
  return Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x))
    * Math.max(0, Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y));
}

function contains(outer: Box, inner: Box): boolean {
  return outer.x <= inner.x && outer.y <= inner.y
    && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
}

// Compares covered area because the scanner treats an existing overlap as unchanged and cannot see pictures.
function geometryOverlaps(
  before: ArtifactShape[],
  after: ArtifactShape[],
  others: Array<{ label: string; box: Box | undefined }>
): { regressed: FindingSummary[]; unverified: string[] } {
  const regressed: FindingSummary[] = [];
  const unverified = new Set<string>();
  for (const target of after) {
    const previous = before.find((shape) => shape.id === target.id);
    if (!previous || stableJson(previous.box) === stableJson(target.box)) {
      continue;
    }
    for (const other of others) {
      if (!other.box) {
        unverified.add(`Overlap with ${other.label} cannot be checked.`);
        continue;
      }
      const background = other.box.w * other.box.h >= 0.7 || contains(other.box, previous.box);
      const grew = overlapArea(target.box, other.box) - overlapArea(previous.box, other.box) > 0.00001;
      if (!background && (grew || (covers(target.box, other.box) && !covers(previous.box, other.box)))) {
        regressed.push({
          code: "SHAPE_OVERLAP",
          severity: "error",
          targetIds: [target.id],
          message: `${target.name} overlaps ${other.label} more than before.`
        });
      }
    }
  }
  return { regressed, unverified: [...unverified] };
}

function summarize(anomaly: XrayAnomaly): FindingSummary {
  return { code: anomaly.code, severity: anomaly.severity, targetIds: anomaly.targetIds, message: anomaly.message };
}

function findingKey(anomaly: XrayAnomaly): string {
  return JSON.stringify([
    anomaly.unitIndex,
    anomaly.code,
    [...anomaly.targetIds].sort(),
    anomaly.evidence.actualFontFamily ?? null,
    anomaly.evidence.actualHex ?? null
  ]);
}

export async function createRepairPreview(scan: SlidexScanResult, anomalyId: string): Promise<RepairPreview> {
  const anomaly = scan.anomalies.find((candidate) => candidate.id === anomalyId);
  const patchSet = createRepairPatchSet(scan, anomalyId);
  const unit = scan.units.find((candidate) => candidate.index === anomaly?.unitIndex);
  if (!anomaly || !unit || !scan.canvas) {
    throw new Error("SLIDEX_PREVIEW_INVALID_SCAN: The finding cannot be located in the scan report.");
  }
  const originalPath = path.resolve(scan.targetPath);
  const originalBytes = await readFile(originalPath);
  if (sha256(originalBytes) !== scan.targetHash) {
    throw new Error("SLIDEX_PREVIEW_STALE_SCAN: The PPTX changed after the scan. Scan it again.");
  }

  const name = path.basename(originalPath, path.extname(originalPath));
  const directory = path.join(path.dirname(originalPath), ".slidex", "preview",
    `${name}.${scan.targetHash.slice(0, 12)}.${randomUUID().slice(0, 8)}`);
  await mkdir(directory, { recursive: true });
  const outputPath = path.join(directory, `${name}.repaired.pptx`);
  await writeFile(outputPath, originalBytes, { flag: "wx" });

  const result = await applySlidePatchSet(
    { ...scan, targetPath: outputPath },
    { ...patchSet, targetPath: outputPath },
    { includeHidden: true }
  );
  const applied = result.status === "applied";
  const after: ScanResult = applied && result.verificationScan ? result.verificationScan : scan;
  const afterUnit = after.units.find((candidate) => candidate.index === unit.index) ?? unit;
  const targetIds = [...new Set(patchSet.patches.map((patch) => patch.targetId))];
  const targetBoxes = [unit, afterUnit].flatMap((candidate) => candidate.shapes
    .filter((shape) => targetIds.includes(shape.id))
    .map((shape) => shape.box));
  const region = previewRegion(targetBoxes);

  const nearbyIds = new Set([unit, afterUnit].flatMap((candidate) => candidate.shapes
    .filter((shape) => touches(shape.box, region))
    .map((shape) => shape.id)));
  const isNearby = (candidate: XrayAnomaly) => candidate.unitIndex === unit.index
    && (candidate.targetIds.some((id) => nearbyIds.has(id)) || Boolean(candidate.region && touches(candidate.region, region)));
  const beforeKeys = new Set(scan.anomalies.map(findingKey));
  const afterKeys = new Set(after.anomalies.map(findingKey));
  const nearby = {
    resolved: scan.anomalies.filter((item) => isNearby(item) && !afterKeys.has(findingKey(item))).map(summarize),
    persisted: after.anomalies.filter((item) => isNearby(item) && beforeKeys.has(findingKey(item))).map(summarize),
    regressed: (applied ? after.anomalies.filter((item) => !beforeKeys.has(findingKey(item))) : result.diff?.regressed ?? [])
      .filter(isNearby)
      .map(summarize)
  };

  const originalFiles = unzipSync(originalBytes) as PackageFiles;
  const others = [
    ...unscannedElements(originalFiles, unit.sourcePath, scan.canvas),
    ...decorationElements(originalFiles, unit.sourcePath, scan.canvas)
  ];
  const targetsOf = (candidate: ArtifactUnit) => candidate.shapes.filter((shape) => targetIds.includes(shape.id));
  const hidden = geometryOverlaps(targetsOf(unit), targetsOf(afterUnit), [
    ...afterUnit.shapes.filter((shape) => !targetIds.includes(shape.id)).map((shape) => ({ label: shape.name, box: shape.box })),
    ...others.map((element) => ({ label: `${element.kind} ${element.name}`, box: element.box }))
  ]);
  nearby.regressed.push(...hidden.regressed);

  const chartPartPath = unit.shapes.find((shape) => targetIds.includes(shape.id))?.metrics?.chartPartPath;
  const afterBytes = applied ? await readFile(outputPath) : originalBytes;
  const unexpected = applied
    ? unexpectedChanges(originalBytes, afterBytes, scan, after, targetIds, unit.sourcePath,
      typeof chartPartPath === "string" ? chartPartPath : undefined)
    : [];
  if (!applied) {
    await rm(outputPath, { force: true });
  }
  const targetResolved = applied && !afterKeys.has(findingKey(anomaly));
  const unchanged = sha256(await readFile(originalPath)) === scan.targetHash;

  const beforeSvg = renderRegionSvg(unit, region, targetIds, scan.canvas, scan.safeMargin, others);
  const afterSvg = renderRegionSvg(afterUnit, region, targetIds, scan.canvas, scan.safeMargin, others);
  const images = {
    kind: "geometry-schematic" as const,
    before: path.join(directory, "before.svg"),
    after: path.join(directory, "after.svg")
  };
  await writeFile(images.before, beforeSvg, "utf8");
  await writeFile(images.after, afterSvg, "utf8");

  const report: RepairReport = {
    schemaVersion: "1.0.0",
    status: result.status,
    verdict: targetResolved && nearby.regressed.length === 0 && unexpected.length === 0
      && hidden.unverified.length === 0 && unchanged ? "passed" : "failed",
    reason: result.reason,
    original: { path: originalPath, sha256: scan.targetHash, unchanged },
    output: applied ? { path: outputPath, sha256: sha256(afterBytes) } : null,
    slide: unit.index,
    shapeIds: targetIds,
    finding: summarize(anomaly),
    operations: patchSet.patches.map(({ op, targetId, arguments: args }) => ({ op, targetId, arguments: args })),
    targetResolved,
    nearby,
    unexpectedChanges: unexpected,
    unverified: hidden.unverified,
    region,
    images
  };
  const reportPath = path.join(directory, "report.json");
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return { report, reportPath, beforeSvg, afterSvg };
}

export function renderPreviewHtml(preview: RepairPreview): string {
  const { report } = preview;
  const list = (title: string, findings: FindingSummary[]) =>
    `<h3>${title} (${findings.length})</h3><ul>${findings
      .map((item) => `<li>[${escapeXml(item.code)}] ${escapeXml(item.message)}</li>`)
      .join("")}</ul>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>.pair{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0}code{word-break:break-all}</style></head><body>
<h2>Slide ${report.slide}: ${escapeXml(report.verdict)}</h2>
<p>[${escapeXml(report.finding.code)}] ${escapeXml(report.finding.message)}</p>
<p>Target resolved: ${report.targetResolved ? "yes" : "no"}. ${escapeXml(report.reason)}</p>
<div class="pair"><figure><figcaption>Before</figcaption>${preview.beforeSvg}</figure><figure><figcaption>After</figcaption>${preview.afterSvg}</figure></div>
<p>Geometry schematic drawn from the PPTX structure, not a PowerPoint rendering.</p>
${list("Resolved nearby", report.nearby.resolved)}
${list("New nearby", report.nearby.regressed)}
${list("Remaining nearby", report.nearby.persisted)}
<p>Shapes: <code>${escapeXml(report.shapeIds.join(", "))}</code></p>
<p>Original SHA-256: <code>${report.original.sha256}</code></p>
<p>Output SHA-256: <code>${report.output?.sha256 ?? "not written"}</code></p>
<p>Unexpected changes: ${report.unexpectedChanges.length === 0 ? "none" : escapeXml(report.unexpectedChanges.join(", "))}</p>
<p>Not checked: ${report.unverified.length === 0 ? "none" : escapeXml(report.unverified.join(" "))}</p>
<p>Report: <code>${escapeXml(preview.reportPath)}</code></p>
</body></html>`;
}

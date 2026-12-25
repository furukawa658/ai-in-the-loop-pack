import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { strFromU8, unzipSync } from "fflate";
import {
  calculateTextBudget,
  indexShapeColors,
  nearestAllowedColor,
  placeholderAnomalies,
  resolveAllowedFont
} from "./brand.js";
import { loadAndValidateConfig, type SafeMargin, type SlidexConfig } from "./config.js";
import { scanPptxNative } from "./native.js";

export const QUALITY_PROFILES = ["presentation", "plan", "partial"] as const;
export type QualityProfile = (typeof QUALITY_PROFILES)[number];
export type SlidexScanResult = ScanResult & {
  profile: QualityProfile;
  configPath: string | null;
  configHash: string;
  safeMargin: SafeMargin;
};

export interface ScanOptions {
  includeHidden?: boolean;
  profile?: QualityProfile;
  safeMargin?: SafeMargin;
  configPath?: string;
  nativeWasmPath?: string;
}

const DEFAULT_MARGIN = {
  left: 0.05,
  right: 0.05,
  top: 0.06,
  bottom: 0.07
};

export function parseQualityProfile(value: unknown): QualityProfile {
  if (value === undefined) {
    return "presentation";
  }
  if (typeof value === "string" && QUALITY_PROFILES.includes(value as QualityProfile)) {
    return value as QualityProfile;
  }
  throw new Error(`Unsupported SLIDEX-RAY profile: ${String(value)}. Use presentation, plan, or partial.`);
}

export function scanQualityProfile(scan: ScanResult): QualityProfile {
  return parseQualityProfile((scan as Partial<SlidexScanResult>).profile);
}

export function scanConfigHash(scan: ScanResult): string {
  return (scan as Partial<SlidexScanResult>).configHash ?? "default:none";
}

export function assertCompatibleScans(baseScan: ScanResult, targetScan: ScanResult): void {
  const baseProfile = scanQualityProfile(baseScan);
  const targetProfile = scanQualityProfile(targetScan);
  if (baseProfile !== targetProfile) {
    throw new Error(`Cannot diff scans with different profiles: ${baseProfile} and ${targetProfile}.`);
  }
  const baseConfig = scanConfigHash(baseScan);
  const targetConfig = scanConfigHash(targetScan);
  if (baseConfig !== targetConfig) {
    throw new Error(`Cannot diff scans with different configHash values: ${baseConfig} and ${targetConfig}. Re-run the baseline scan.`);
  }
}

function profileRatio(anomaly: XrayAnomaly): number | undefined {
  const estimated = anomaly.evidence?.estimatedLinesNeeded;
  const capacity = anomaly.evidence?.capacityLines;
  return typeof estimated === "number" && typeof capacity === "number" && capacity > 0
    ? estimated / capacity
    : undefined;
}

export function applyQualityProfile(
  anomalies: XrayAnomaly[],
  profile: QualityProfile
): XrayAnomaly[] {
  return anomalies
    .filter((anomaly) => {
      if (profile === "presentation") {
        return true;
      }
      if (profile === "partial") {
        if (anomaly.code === "TEXT_BOX_TIGHT") {
          return false;
        }
        if (anomaly.code === "SAFE_MARGIN_VIOLATION" && anomaly.severity === "warning") {
          return false;
        }
        if ([
          "ELEMENT_MISALIGNED",
          "ADJACENT_GAP_TOO_SMALL",
          "TITLE_CLEARANCE_TOO_SMALL",
          "SHAPE_FILL_AND_LINE",
          "GRADIENT_FILL_DETECTED",
          "SHAPE_SHADOW_DETECTED",
          "SHAPE_GLOW_DETECTED",
          "SHAPE_BEVEL_DETECTED",
          "TEXT_EFFECT_DETECTED",
          "PSEUDO_TABLE_DETECTED",
          "TABLE_GRID_TOO_DENSE",
          "TABLE_CELL_PADDING_TOO_SMALL",
          "TABLE_ALIGNMENT_INCONSISTENT",
          "CHART_DOUGHNUT_DISCOURAGED",
          "CHART_DATA_LABELS_MISSING",
          "CHART_VALUES_NOT_SORTED",
          "CHART_GRIDLINES_EXCESSIVE",
          "CHART_BORDER_NOISE",
          "PIE_TOO_MANY_CATEGORIES"
        ].includes(anomaly.code)) {
          return false;
        }
        return true;
      }
      if (anomaly.code !== "TEXT_BOX_TIGHT") {
        return true;
      }
      const ratio = profileRatio(anomaly);
      return ratio === undefined || ratio >= 0.95;
    })
    .map((anomaly) => ({
      ...anomaly,
      evidence: {
        ...(anomaly.evidence ?? {}),
        profile
      }
    }));
}

const SERIF_FONT_PATTERN = /serif|mincho|mingcho|明朝|songti|simsun|times new roman|georgia|cambria/i;

function profileFontMinimum(profile: QualityProfile, isTitle = false, config: SlidexConfig | null = null): number {
  const configured = isTitle
    ? config?.typography?.minTitleFontSizePt
    : config?.typography?.minBodyFontSizePt;
  return configured ?? (profile === "presentation" ? (isTitle ? 28 : 28) : 10);
}

function horizontalOverlap(left: { x: number; w: number }, right: { x: number; w: number }): number {
  return Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x));
}

function layoutAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  const output: XrayAnomaly[] = [];
  const geometryProfileEvidence = (profileValue: QualityProfile) => ({ profile: profileValue });
  for (const unit of units) {
    const editable = unit.shapes.filter((shape) =>
      shape.metrics?.isPlaceholder !== true
      && shape.metrics?.isTable !== true
      && Boolean(shape.text?.trim()));
    const byTop = [...editable].sort((left, right) => left.box.y - right.box.y || left.box.x - right.box.x);
    for (let upperIndex = 0; upperIndex < byTop.length - 1; upperIndex += 1) {
      const upper = byTop[upperIndex]!;
      for (let lowerIndex = upperIndex + 1; lowerIndex < byTop.length; lowerIndex += 1) {
        const lower = byTop[lowerIndex]!;
        const topDistance = lower.box.y - (upper.box.y + upper.box.h);
        if (topDistance > 0.08) {
          break;
        }
        const overlap = horizontalOverlap(upper.box, lower.box);
        if (overlap <= 0.25 * Math.min(upper.box.w, lower.box.w) || topDistance < 0) {
          continue;
        }
        const gap = topDistance;
        const edgeOffset = Math.abs(lower.box.x - upper.box.x);
      if (gap >= 0 && gap < 0.03) {
        output.push({
          id: `${unit.index}-${upper.id}-${lower.id}-gap`,
          code: "ADJACENT_GAP_TOO_SMALL",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [upper.id, lower.id],
          message: `${upper.name} and ${lower.name} have ${(gap * 100).toFixed(1)}% of slide height between them.`,
          evidence: { ...geometryProfileEvidence(profile), gap, recommendedMinimum: 0.03 },
          region: {
            x: Math.min(upper.box.x, lower.box.x),
            y: upper.box.y,
            w: Math.max(upper.box.x + upper.box.w, lower.box.x + lower.box.w) - Math.min(upper.box.x, lower.box.x),
            h: lower.box.y + lower.box.h - upper.box.y
          }
        });
      }
      if (gap >= 0 && edgeOffset > 0.003 && edgeOffset < 0.03) {
        output.push({
          id: `${unit.index}-${upper.id}-${lower.id}-alignment`,
          code: "ELEMENT_MISALIGNED",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [upper.id, lower.id],
          message: `${upper.name} and ${lower.name} differ by ${(edgeOffset * 100).toFixed(1)}% of slide width on their left edge.`,
          evidence: { ...geometryProfileEvidence(profile), edgeOffset, tolerance: 0.003 },
          region: {
            x: Math.min(upper.box.x, lower.box.x),
            y: upper.box.y,
            w: Math.max(upper.box.x + upper.box.w, lower.box.x + lower.box.w) - Math.min(upper.box.x, lower.box.x),
            h: lower.box.y + lower.box.h - upper.box.y
          }
        });
        }
      }
    }

    const titles = unit.shapes.filter((shape) =>
      shape.metrics?.isPlaceholder === true
      && (shape.metrics.placeholderType === "title" || shape.metrics.placeholderType === "ctrTitle")
    );
    for (const title of titles) {
      const content = unit.shapes
        .filter((shape) => shape.id !== title.id && shape.metrics?.isPlaceholder !== true)
        .filter((shape) => horizontalOverlap(title.box, shape.box) > 0.2 * Math.min(title.box.w, shape.box.w))
        .filter((shape) => shape.box.y >= title.box.y + title.box.h)
        .sort((left, right) => left.box.y - right.box.y)[0];
      if (!content) {
        continue;
      }
      const clearance = content.box.y - (title.box.y + title.box.h);
      if (clearance >= 0 && clearance < 0.03) {
        output.push({
          id: `${unit.index}-${title.id}-${content.id}-title-clearance`,
          code: "TITLE_CLEARANCE_TOO_SMALL",
          severity: "info",
          unitIndex: unit.index,
          targetIds: [title.id, content.id],
          message: `${title.name} has less than the recommended clearance before ${content.name}.`,
          evidence: { profile, clearance, recommendedMinimum: 0.03 },
          region: {
            x: Math.min(title.box.x, content.box.x),
            y: title.box.y,
            w: Math.max(title.box.x + title.box.w, content.box.x + content.box.w) - Math.min(title.box.x, content.box.x),
            h: content.box.y + content.box.h - title.box.y
          }
        });
      }
    }
  }
  return output;
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_match, encoded: string) => {
      const number = encoded.toLowerCase().startsWith("x")
        ? Number.parseInt(encoded.slice(1), 16)
        : Number.parseInt(encoded, 10);
      return Number.isFinite(number) ? String.fromCodePoint(number) : _match;
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

function relationshipPath(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  return slash < 0
    ? `_rels/${partPath}.rels`
    : `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

function resolvePackagePath(partPath: string, target: string): string {
  const combined = target.startsWith("/")
    ? target.slice(1)
    : `${partPath.slice(0, partPath.lastIndexOf("/") + 1)}${target}`;
  const parts: string[] = [];
  for (const segment of combined.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

function xmlAttribute(element: string, name: string): string | undefined {
  return element.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

function speakerNotesBySlide(
  bytes: Uint8Array,
  units: ScanResult["units"]
): Map<number, string> {
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const output = new Map<number, string>();
  for (const unit of units) {
    const relationships = files[relationshipPath(unit.sourcePath)];
    if (!relationships) {
      continue;
    }
    const xml = strFromU8(relationships);
    for (const match of xml.matchAll(/<Relationship\b[^>]*\/?\s*>/g)) {
      const relationship = match[0];
      if (!xmlAttribute(relationship, "Type")?.endsWith("/notesSlide")) {
        continue;
      }
      const target = xmlAttribute(relationship, "Target");
      if (!target) {
        continue;
      }
      const notes = files[resolvePackagePath(unit.sourcePath, target)];
      if (!notes) {
        continue;
      }
      const text = [...strFromU8(notes).matchAll(/<(?:a:)?t>([\s\S]*?)<\/(?:a:)?t>/g)]
        .map((entry) => decodeXml(entry[1] ?? ""))
        .join(" ");
      output.set(unit.index, text.trim());
      break;
    }
  }
  return output;
}

function crossSlideAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  if (profile !== "plan") {
    return [];
  }
  const output: XrayAnomaly[] = [];
  const add = (
    code: string,
    message: string,
    unitIndex: number,
    targetIds: string[],
    evidence: Record<string, unknown>
  ) => output.push({
    id: `${unitIndex}-${code.toLowerCase()}`,
    code,
    severity: "warning",
    unitIndex,
    targetIds,
    message,
    evidence: { profile, ...evidence }
  });

  const displayed = units.flatMap((unit) => unit.shapes
    .filter((shape) => /^\d{1,3}$/.test(shape.text?.trim() ?? "")
      && shape.box.x <= 0.1
      && shape.box.y <= 0.1)
    .map((shape) => ({ unit, shape, number: Number(shape.text?.trim()) })));
  const mismatches = displayed.filter((entry) => entry.number !== entry.unit.index);
  const duplicateNumbers = [...new Set(displayed.map((entry) => entry.number))]
    .filter((number) => displayed.filter((entry) => entry.number === number).length > 1);
  if (mismatches.length > 0 || duplicateNumbers.length > 0) {
    add(
      "PAGE_NUMBER_INCONSISTENT",
      "Displayed page numbers do not match slide positions or are duplicated.",
      displayed[0]?.unit.index ?? units[0]!.index,
      displayed.filter((entry) => mismatches.includes(entry) || duplicateNumbers.includes(entry.number)).map((entry) => entry.shape.id),
      {
        mismatches: mismatches.map((entry) => ({ slide: entry.unit.index, displayed: entry.number })),
        duplicateNumbers
      }
    );
  }

  const missingReferences: Array<{ slide: number; page: number; shapeId: string }> = [];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      for (const match of shape.text?.matchAll(/\bpages?\s+(\d+(?:\s*[-,]\s*\d+)*)/gi) ?? []) {
        for (const page of match[1]!.match(/\d+/g) ?? []) {
          const value = Number(page);
          if (value < 1 || value > units.length) {
            missingReferences.push({ slide: unit.index, page: value, shapeId: shape.id });
          }
        }
      }
    }
  }
  if (missingReferences.length > 0) {
    add("PAGE_REFERENCE_MISSING", "Page references point outside the current deck.", missingReferences[0]!.slide,
      [...new Set(missingReferences.map((reference) => reference.shapeId))], { references: missingReferences });
  }

  const continuations = new Map<string, Array<{ unit: number; start: number; end: number; total: number; shapeId: string }>>();
  for (const unit of units) {
    for (const shape of unit.shapes) {
      const match = shape.text?.trim().match(/^(.*?)\s*\((\d+)-(\d+)\/(\d+)\)$/);
      if (!match) {
        continue;
      }
      const base = match[1]!.trim();
      const entries = continuations.get(base) ?? [];
      entries.push({ unit: unit.index, start: Number(match[2]), end: Number(match[3]), total: Number(match[4]), shapeId: shape.id });
      continuations.set(base, entries);
    }
  }
  for (const [base, entries] of continuations) {
    let expected = 1;
    const total = entries[0]?.total;
    const invalid = entries.some((entry) => {
      const result = entry.start !== expected || entry.end < entry.start || entry.total !== total;
      expected = entry.end + 1;
      return result;
    }) || entries.at(-1)?.end !== total;
    if (invalid) {
      add("CONTINUATION_RANGE_INVALID", `Continuation range for ${base} is incomplete or out of order.`, entries[0]!.unit,
        entries.map((entry) => entry.shapeId), { title: base, ranges: entries });
    }
  }

  const legendEntries = new Map<string, Array<{ unit: number; meaning: string; shapeId: string }>>();
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (!/legend|milestone|key/i.test(shape.name)) {
        continue;
      }
      for (const match of shape.text?.matchAll(/^\s*(\d+)\s+(.+)$/gm) ?? []) {
        const entries = legendEntries.get(match[1]!) ?? [];
        entries.push({ unit: unit.index, meaning: match[2]!.trim(), shapeId: shape.id });
        legendEntries.set(match[1]!, entries);
      }
    }
  }
  for (const [number, entries] of legendEntries) {
    const meanings = [...new Set(entries.map((entry) => entry.meaning))];
    if (meanings.length > 1) {
      add("LEGEND_NUMBER_REUSED", `Legend number ${number} has different meanings across slides.`, entries[0]!.unit,
        entries.map((entry) => entry.shapeId), { number, entries });
    }
  }

  const roleTerms = ["our company", "our organization", "our team"];
  const foundTerms = roleTerms.filter((term) => units.some((unit) =>
    unit.shapes.some((shape) => shape.text?.toLowerCase().includes(term))));
  if (foundTerms.length > 1) {
    add("TERMINOLOGY_DRIFT", "The deck uses multiple role terms for the delivering organization.", units[0]!.index,
      units.flatMap((unit) => unit.shapes)
        .filter((shape) => foundTerms.some((term) => shape.text?.toLowerCase().includes(term)))
        .map((shape) => shape.id), { terms: foundTerms });
  }
  return output;
}

function deliveryAnomalies(
  units: ScanResult["units"],
  bytes: Uint8Array,
  profile: QualityProfile
): XrayAnomaly[] {
  if (profile !== "plan" || units.length === 0) {
    return [];
  }
  const output: XrayAnomaly[] = [];
  const first = units[0]!;
  const allText = (unit: ScanResult["units"][number]) => unit.shapes
    .map((shape) => shape.text ?? "")
    .filter(Boolean)
    .join(" ");
  const add = (
    code: string,
    message: string,
    unitIndex: number,
    targetIds: string[] = [],
    evidence: Record<string, unknown> = {},
    region?: XrayAnomaly["region"]
  ) => output.push({
    id: `${unitIndex}-${code.toLowerCase()}`,
    code,
    severity: "warning",
    unitIndex,
    targetIds,
    message,
    evidence: { profile, ...evidence },
    ...(region ? { region } : {})
  });

  const hasCoverTitle = first.shapes.some((shape) =>
    shape.metrics?.placeholderType === "title"
      || shape.metrics?.placeholderType === "ctrTitle"
      || /cover|title/i.test(shape.name)
  );
  if (!hasCoverTitle) {
    add("COVER_MISSING", "The first slide has no identifiable cover title.", first.index);
  }
  if (!units.some((unit) => /table of contents|contents|agenda/i.test(`${unit.name} ${allText(unit)}`))) {
    add("TABLE_OF_CONTENTS_MISSING", "The deck has no identifiable table of contents or agenda.", first.index);
  }

  const genericName = /^(?:TextBox|Text Box|Rectangle|Shape|Group)\s+\d+$/i;
  for (const unit of units) {
    for (const shape of unit.shapes) {
      const text = shape.text?.trim() ?? "";
      if (/callout|comment|note|sticky/i.test(shape.name)
        || /\?\s*\([^)]{1,40}\)\s*$/.test(text)) {
        add(
          "INTERNAL_COMMENT_LEFT",
          `${shape.name} appears to contain an internal review comment.`,
          unit.index,
          [shape.id],
          { textPreview: text.slice(0, 80) },
          shape.box
        );
      }
      if (genericName.test(shape.name)) {
        add("GENERIC_SHAPE_NAME", `${shape.name} uses a generated generic shape name.`, unit.index, [shape.id], {}, shape.box);
      }
    }
  }

  const last = units[units.length - 1]!;
  const lastTexts = last.shapes.map((shape) => shape.text?.trim() ?? "").filter(Boolean);
  const thankYou = /^(?:thank you(?: for your attention)?|thanks for listening)[.!\s]*$/i;
  if (lastTexts.length > 0 && lastTexts.every((text) => thankYou.test(text))) {
    add("THANK_YOU_ONLY_FINAL_SLIDE", "The final slide contains only a thank-you message; use a summary slide.", last.index,
      last.shapes.map((shape) => shape.id), {}, last.shapes[0]?.box);
  }

  const notes = speakerNotesBySlide(bytes, units);
  for (const unit of units) {
    const noteText = notes.get(unit.index);
    if (!noteText) {
      continue;
    }
    if (/previous version|revision history|\d{4}[/. -]\d{1,2}[/. -]\d{1,2}\s+\d{1,2}:\d{2}/i.test(noteText)) {
      add("SPEAKER_NOTES_HISTORY", `Slide ${unit.index} speaker notes contain revision history.`, unit.index, [], {
        notePreview: noteText.slice(0, 80)
      });
    }
    const normalizedNotes = normalizeText(noteText);
    const bodyLines = unit.shapes
      .map((shape) => shape.text?.trim() ?? "")
      .filter((text) => text.length >= 20);
    if (bodyLines.some((text) => normalizedNotes.includes(normalizeText(text)))) {
      add("SPEAKER_NOTES_DUPLICATE_BODY", `Slide ${unit.index} speaker notes duplicate on-slide body text.`, unit.index);
    }
  }
  return output;
}

function chartAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  const output: XrayAnomaly[] = [];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (shape.metrics?.isChart !== true) {
        continue;
      }
      const chartType = String(shape.metrics.chartType ?? "unknown");
      const values = Array.isArray(shape.metrics.chartValues)
        ? shape.metrics.chartValues.filter((value): value is number => typeof value === "number")
        : [];
      const barDirection = String(shape.metrics.chartBarDirection ?? "column");
      const add = (
        code: string,
        severity: XrayAnomaly["severity"],
        message: string,
        evidence: Record<string, unknown>
      ) => output.push({
        id: `${unit.index}-${shape.id}-${code.toLowerCase()}`,
        code,
        severity,
        unitIndex: unit.index,
        targetIds: [shape.id],
        message,
        evidence: { profile, shapeName: shape.name, chartType, ...evidence },
        region: shape.box
      });
      if (shape.metrics.chartIs3d === true) {
        add("CHART_3D_FORBIDDEN", "error", `${shape.name} uses a 3D chart that distorts visual comparison.`, {});
      }
      if (shape.metrics.chartIsDoughnut === true) {
        add("CHART_DOUGHNUT_DISCOURAGED", "warning", `${shape.name} uses a doughnut chart; use a pie or bar chart.`, {});
      }
      const minimum = Number(shape.metrics.chartMinimumScale ?? 0);
      if ((chartType === "barChart" || chartType === "bar3DChart") && minimum > 0) {
        add("CHART_AXIS_NOT_ZERO", "error", `${shape.name} starts its bar axis at ${minimum} instead of zero.`, {
          minimumScale: minimum
        });
      }
      if (barDirection === "bar" && shape.metrics.chartHasDataLabels !== true) {
        add("CHART_DATA_LABELS_MISSING", "warning", `${shape.name} omits values beside its horizontal bars.`, {});
      }
      const isDescending = values.every((value, index) => index === 0 || values[index - 1]! >= value);
      const seriesCount = Number(shape.metrics.chartSeriesCount ?? 0);
      if (barDirection === "bar" && seriesCount === 1 && values.length > 1 && !isDescending) {
        add("CHART_VALUES_NOT_SORTED", "warning", `${shape.name} is a horizontal bar chart whose values are not descending.`, { values });
      }
      const gridlineCount = Number(shape.metrics.chartGridlineCount ?? 0);
      if (gridlineCount > 0) {
        add("CHART_GRIDLINES_EXCESSIVE", "warning", `${shape.name} includes ${gridlineCount} major gridline set(s).`, {
          gridlineCount
        });
      }
      if (shape.metrics.chartHasBorder === true) {
        add("CHART_BORDER_NOISE", "warning", `${shape.name} uses a chart-area border.`, {});
      }
      if ((chartType === "pieChart" || chartType === "doughnutChart") && values.length > 6) {
        add("PIE_TOO_MANY_CATEGORIES", "warning", `${shape.name} contains ${values.length} pie categories; prefer at most 6.`, {
          categoryCount: values.length
        });
      }
    }
  }
  return output;
}

function tableAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  const output: XrayAnomaly[] = [];
  const addFinding = (
    unitIndex: number,
    shapeId: string,
    shapeName: string,
    code: string,
    message: string,
    box: { x: number; y: number; w: number; h: number; right?: number; bottom?: number },
    evidence: Record<string, unknown>
  ) => output.push({
    id: `${unitIndex}-${shapeId}-${code.toLowerCase()}`,
    code,
    severity: "warning",
    unitIndex,
    targetIds: [shapeId],
    message,
    evidence: { profile, shapeName, ...evidence },
    region: box
  });
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (shape.metrics?.isTable !== true) {
        continue;
      }
      const columns = Number(shape.metrics.tableColumnCount ?? 0);
      const verticalBorders = Number(shape.metrics.visibleVerticalBorders ?? 0);
      const horizontalBorders = Number(shape.metrics.visibleHorizontalBorders ?? 0);
      const padding = Number(shape.metrics.smallCellPaddingCount ?? 0);
      const alignment = Number(shape.metrics.tableAlignmentMismatchCount ?? 0);
      if (verticalBorders > 0 || (columns > 0 && horizontalBorders > columns * 2)) {
        addFinding(
          unit.index,
          shape.id,
          shape.name,
          "TABLE_GRID_TOO_DENSE",
          `${shape.name} uses dense table grid lines; prefer a minimal horizontal rule set.`,
          shape.box,
          { columns, visibleVerticalBorders: verticalBorders, visibleHorizontalBorders: horizontalBorders }
        );
      }
      if (padding > 0) {
        addFinding(
          unit.index,
          shape.id,
          shape.name,
          "TABLE_CELL_PADDING_TOO_SMALL",
          `${shape.name} contains ${padding} cell(s) with less than 0.06in vertical padding.`,
          shape.box,
          { affectedCellCount: padding, minimumInches: 0.06 }
        );
      }
      if (alignment > 0) {
        addFinding(
          unit.index,
          shape.id,
          shape.name,
          "TABLE_ALIGNMENT_INCONSISTENT",
          `${shape.name} contains ${alignment} cell(s) whose text or numeric alignment is inconsistent.`,
          shape.box,
          { mismatchCount: alignment }
        );
      }
    }

    const lines = unit.shapes.filter((shape) => shape.metrics?.isConnector === true);
    const candidates = unit.shapes
      .filter((shape) => shape.text?.trim() && shape.metrics?.isPlaceholder !== true && shape.metrics?.isTable !== true)
      .sort((left, right) => left.box.x - right.box.x);
    const columns: typeof candidates[] = [];
    for (const candidate of candidates) {
      const column = columns.find((items) => Math.abs(items[0]!.box.x - candidate.box.x) <= 0.02);
      if (column) {
        column.push(candidate);
      } else {
        columns.push([candidate]);
      }
    }
    const gridColumns = columns.filter((items) => items.length >= 3);
    if (gridColumns.length >= 2 && lines.length >= 3) {
      const gridShapes = gridColumns.flat();
      const targets = [...gridShapes, ...lines];
      const left = Math.min(...targets.map((shape) => shape.box.x));
      const top = Math.min(...targets.map((shape) => shape.box.y));
      const right = Math.max(...targets.map((shape) => shape.box.x + shape.box.w));
      const bottom = Math.max(...targets.map((shape) => shape.box.y + shape.box.h));
      output.push({
        id: `${unit.index}-pseudo-table`,
        code: "PSEUDO_TABLE_DETECTED",
        severity: "warning",
        unitIndex: unit.index,
        targetIds: targets.map((shape) => shape.id),
        message: "Text boxes and connectors form a table-like grid; use a PowerPoint table object.",
        evidence: { profile, textBoxCount: gridShapes.length, columnCount: gridColumns.length, lineCount: lines.length },
        region: { x: left, y: top, w: right - left, h: bottom - top, right, bottom }
      });
    }
  }
  return output;
}

function styleAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  const output: XrayAnomaly[] = [];
  const checks: Array<[string, string, string]> = [
    ["hasGradientFill", "GRADIENT_FILL_DETECTED", "uses a gradient fill"],
    ["hasShadow", "SHAPE_SHADOW_DETECTED", "uses a shadow effect"],
    ["hasGlow", "SHAPE_GLOW_DETECTED", "uses a glow effect"],
    ["hasBevel", "SHAPE_BEVEL_DETECTED", "uses a bevel effect"],
    ["hasTextEffect", "TEXT_EFFECT_DETECTED", "uses a text effect"]
  ];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (shape.metrics?.isPlaceholder === true) {
        continue;
      }
      const add = (code: string, message: string, evidence: Record<string, unknown>) => {
        output.push({
          id: `${unit.index}-${shape.id}-${code.toLowerCase()}`,
          code,
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} ${message}.`,
          evidence: { profile, shapeName: shape.name, ...evidence },
          region: shape.box
        });
      };
      if (shape.metrics?.hasVisibleFill === true && shape.metrics?.hasVisibleLine === true) {
        add("SHAPE_FILL_AND_LINE", "combines a visible fill and outline", {
          hasVisibleFill: true,
          hasVisibleLine: true
        });
      }
      for (const [metric, code, message] of checks) {
        if (shape.metrics?.[metric] === true) {
          add(code, message, { metric });
        }
      }
    }
  }
  return output;
}

function typographyAnomalies(
  units: ScanResult["units"],
  profile: QualityProfile,
  config: SlidexConfig | null
): XrayAnomaly[] {
  const output: XrayAnomaly[] = [];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (!shape.text?.trim() || shape.metrics?.isPlaceholder === true) {
        continue;
      }
      const inherited = Number(shape.metrics?.inheritedFontRunCount ?? 0);
      const runCount = Number(shape.metrics?.fontRunCount ?? 0);
      const minimumSize = Number(shape.metrics?.minFontSizePt ?? 0);
      const names = Array.isArray(shape.metrics?.fontNames)
        ? shape.metrics.fontNames.filter((name): name is string => typeof name === "string")
        : [];
      const baseEvidence = {
        profile,
        shapeName: shape.name,
        fontNames: names,
        fontRunCount: runCount
      };
      const region = {
        x: shape.box.x,
        y: shape.box.y,
        w: shape.box.w,
        h: shape.box.h,
        right: shape.box.right,
        bottom: shape.box.bottom
      };
      if (inherited > 0) {
        output.push({
          id: `${shape.id}-font-inherited`,
          code: "FONT_INHERITED",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} inherits its font for ${inherited} text run(s).`,
          evidence: { ...baseEvidence, inheritedFontRunCount: inherited },
          region
        });
      }
      const serifNames = names.filter((name) => SERIF_FONT_PATTERN.test(name));
      if (serifNames.length > 0) {
        output.push({
          id: `${shape.id}-font-serif`,
          code: "SERIF_FONT_DETECTED",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} uses a serif typeface: ${serifNames.join(", ")}.`,
          evidence: { ...baseEvidence, serifFontNames: serifNames },
          region
        });
      }
      const isTitle = shape.metrics?.placeholderType === "title"
        || shape.metrics?.placeholderType === "ctrTitle"
        || /title/i.test(shape.name);
      const configuredMinimum = profileFontMinimum(profile, isTitle, config);
      const effectiveMinimum = shape.metrics?.isTable === true && profile === "plan"
        ? Math.min(8, configuredMinimum)
        : configuredMinimum;
      if (minimumSize > 0 && minimumSize < effectiveMinimum) {
        output.push({
          id: `${shape.id}-font-size`,
          code: "FONT_SIZE_BELOW_MINIMUM",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} uses ${minimumSize}pt text below the ${effectiveMinimum}pt ${profile} minimum.`,
          evidence: { ...baseEvidence, minimumFontSizePt: minimumSize, requiredMinimumPt: effectiveMinimum },
          region
        });
      }
    }
  }
  return output;
}

function brandTypographyAnomalies(
  units: ScanResult["units"],
  profile: QualityProfile,
  config: SlidexConfig | null
): XrayAnomaly[] {
  const allowed = config?.typography?.allowedFontFamilies ?? [];
  if (allowed.length === 0) {
    return [];
  }
  const output: XrayAnomaly[] = [];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if (!shape.text?.trim() || (shape.groupPath?.length ?? 0) > 0) {
        continue;
      }
      const names = Array.isArray(shape.metrics?.fontNames)
        ? shape.metrics.fontNames.filter((name): name is string => typeof name === "string")
        : [];
      for (const actual of names) {
        // Theme references are reported as FONT_INHERITED and have no literal typeface to replace.
        if (actual.startsWith("+")) {
          continue;
        }
        const replacement = resolveAllowedFont(actual, allowed);
        if (!replacement) {
          continue;
        }
        output.push({
          id: `${unit.index}-${shape.id}-font-brand-${actual.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
          code: "FONT_FAMILY_NOT_ALLOWED",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} uses ${actual}, which is outside the configured brand font families.`,
          evidence: {
            profile,
            shapeName: shape.name,
            actualFontFamily: actual,
            allowedFontFamilies: allowed,
            suggestedFontFamily: replacement.fontFamily,
            mappingConfidence: replacement.confidence,
            repairability: "patchable-font"
          },
          region: shape.box,
          remediationHint: `Replace ${actual} with ${replacement.fontFamily}.`
        });
      }
    }
  }
  return output;
}

function brandColorAnomalies(
  units: ScanResult["units"],
  bytes: Uint8Array,
  profile: QualityProfile,
  config: SlidexConfig | null
): XrayAnomaly[] {
  const palette = config?.palette;
  if (!palette?.allowedHex?.length) {
    return [];
  }
  const output: XrayAnomaly[] = [];
  const colorIndex = indexShapeColors(bytes, units);
  for (const unit of units) {
    for (const shape of unit.shapes) {
      if ((shape.groupPath?.length ?? 0) > 0) {
        continue;
      }
      for (const color of colorIndex.get(`${unit.index}:${shape.id}`) ?? []) {
        if ((color.target === "shape" && palette.checkShapes === false)
          || (color.target === "text" && palette.checkText === false)) {
          continue;
        }
        const actualHex = color.hex;
        const nearest = nearestAllowedColor(actualHex, palette);
        if (!nearest || nearest.deltaE <= (palette.toleranceDeltaE ?? 3)) {
          continue;
        }
        output.push({
          id: `${unit.index}-${shape.id}-brand-color-${actualHex.slice(1).toLowerCase()}`,
          code: "COLOR_NOT_ALLOWED",
          severity: "warning",
          unitIndex: unit.index,
          targetIds: [shape.id],
          message: `${shape.name} uses ${actualHex}, which is outside the configured brand palette.`,
          evidence: {
            profile,
            shapeName: shape.name,
            actualHex,
            nearestAllowedHex: nearest.nearestAllowedHex,
            deltaE: nearest.deltaE,
            toleranceDeltaE: palette.toleranceDeltaE ?? 3,
            target: color.target,
            repairability: "manual-review"
          },
          region: shape.box
        });
        break;
      }
    }
  }
  return output;
}

function addTextBudgets(
  anomalies: XrayAnomaly[],
  units: ScanResult["units"],
  canvas: ScanResult["canvas"],
  profile: QualityProfile,
  config: SlidexConfig | null
): XrayAnomaly[] {
  if (!canvas) {
    return anomalies;
  }
  return anomalies.map((anomaly) => {
    if (anomaly.code !== "TEXT_BOX_OVERFLOW_ESTIMATED" || anomaly.targetIds.length !== 1) {
      return anomaly;
    }
    const unit = units.find((candidate) => candidate.index === anomaly.unitIndex);
    const shape = unit?.shapes.find((candidate) => candidate.id === anomaly.targetIds[0]);
    if (!shape?.text?.trim()) {
      return anomaly;
    }
    const isTitle = shape.metrics?.placeholderType === "title"
      || shape.metrics?.placeholderType === "ctrTitle"
      || /title/i.test(shape.name);
    const budget = calculateTextBudget(shape, canvas, profileFontMinimum(profile, isTitle, config));
    if (!budget || budget.reductionNeeded === 0) {
      return anomaly;
    }
    return {
      ...anomaly,
      evidence: {
        ...anomaly.evidence,
        textBudget: {
          currentChars: budget.currentChars,
          targetMaxChars: budget.targetMaxChars,
          reductionNeeded: budget.reductionNeeded,
          cjkRatio: budget.cjkRatio,
          unit: budget.unit
        },
        repairability: "agent-rewrite-required"
      },
      remediationHint: `Shorten the text to at most ${budget.targetMaxChars} weighted characters, then apply replace_text.`,
      review: {
        disposition: "ai_review",
        reason: "The text must be rewritten without changing its meaning before a replace_text patch can be applied."
      }
    };
  });
}

export async function scanPptx(targetPath: string, options: ScanOptions = {}): Promise<SlidexScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const resolvedConfig = loadAndValidateConfig(resolvedPath, options.configPath);
  const profile = parseQualityProfile(options.profile ?? resolvedConfig.config?.defaultProfile);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const safeMargin = { ...(resolvedConfig.config?.layout?.safeMargin ?? DEFAULT_MARGIN), ...options.safeMargin };
  const native = await scanPptxNative(bytes, safeMargin, options.nativeWasmPath);
  const units = options.includeHidden === false
    ? native.units.filter((unit) => !unit.hidden)
    : native.units;
  const includedUnitIndexes = new Set(units.map((unit) => unit.index));
  const anomalies = addTextBudgets([
    ...applyQualityProfile(
      native.anomalies.filter((anomaly) => includedUnitIndexes.has(anomaly.unitIndex)),
      profile
    ),
    ...typographyAnomalies(units, profile, resolvedConfig.config),
    ...brandTypographyAnomalies(units, profile, resolvedConfig.config),
    ...brandColorAnomalies(units, bytes, profile, resolvedConfig.config),
    ...placeholderAnomalies(units, profile, resolvedConfig.config),
    ...applyQualityProfile(layoutAnomalies(units, profile), profile),
    ...applyQualityProfile(styleAnomalies(units, profile), profile),
    ...applyQualityProfile(tableAnomalies(units, profile), profile),
    ...applyQualityProfile(chartAnomalies(units, profile), profile),
    ...deliveryAnomalies(units, bytes, profile),
    ...crossSlideAnomalies(units, profile)
  ], units, native.canvas, profile, resolvedConfig.config);
  if (resolvedConfig.config?.delivery?.disallowHiddenSlides && units.some((unit) => unit.hidden)) {
    for (const unit of units.filter((candidate) => candidate.hidden)) {
      anomalies.push({
        id: `${unit.index}-hidden-slide-forbidden`,
        code: "HIDDEN_SLIDE_FORBIDDEN",
        severity: "error",
        unitIndex: unit.index,
        targetIds: [],
        message: `Hidden slide ${unit.index} is not allowed by the project delivery rules.`,
        evidence: { profile, hidden: true, repairability: "manual-review" }
      });
    }
  }

  return {
    schemaVersion: "1.0.0",
    scanId: `slidex-${randomUUID()}`,
    domain: "slidex-ray",
    provider: native.provider,
    profile,
    configPath: resolvedConfig.configPath,
    configHash: resolvedConfig.configHash,
    safeMargin,
    targetPath: resolvedPath,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: units.length,
      errorCount: anomalies.filter((anomaly) => anomaly.severity === "error").length,
      warningCount: anomalies.filter((anomaly) => anomaly.severity === "warning").length,
      infoCount: anomalies.filter((anomaly) => anomaly.severity === "info").length
    },
    canvas: native.canvas,
    units,
    anomalies
  };
}

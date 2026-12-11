import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanPptxNative } from "./native.js";

export const QUALITY_PROFILES = ["presentation", "plan", "partial"] as const;
export type QualityProfile = (typeof QUALITY_PROFILES)[number];
export type SlidexScanResult = ScanResult & { profile: QualityProfile };

export interface ScanOptions {
  includeHidden?: boolean;
  profile?: QualityProfile;
  safeMargin?: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  };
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
          "TEXT_EFFECT_DETECTED"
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

function profileFontMinimum(profile: QualityProfile): number {
  return profile === "presentation" ? 28 : 10;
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

function typographyAnomalies(units: ScanResult["units"], profile: QualityProfile): XrayAnomaly[] {
  const minimum = profileFontMinimum(profile);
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
      const effectiveMinimum = shape.metrics?.isTable === true && profile === "plan"
        ? 8
        : minimum;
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

export async function scanPptx(targetPath: string, options: ScanOptions = {}): Promise<SlidexScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const profile = parseQualityProfile(options.profile);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const native = await scanPptxNative(bytes, options.safeMargin ?? DEFAULT_MARGIN, options.nativeWasmPath);
  const units = options.includeHidden === false
    ? native.units.filter((unit) => !unit.hidden)
    : native.units;
  const includedUnitIndexes = new Set(units.map((unit) => unit.index));
  const anomalies = [
    ...applyQualityProfile(
      native.anomalies.filter((anomaly) => includedUnitIndexes.has(anomaly.unitIndex)),
      profile
    ),
    ...typographyAnomalies(units, profile),
    ...applyQualityProfile(layoutAnomalies(units, profile), profile),
    ...applyQualityProfile(styleAnomalies(units, profile), profile)
  ];

  return {
    schemaVersion: "1.0.0",
    scanId: `slidex-${randomUUID()}`,
    domain: "slidex-ray",
    provider: native.provider,
    profile,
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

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
    ...typographyAnomalies(units, profile)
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

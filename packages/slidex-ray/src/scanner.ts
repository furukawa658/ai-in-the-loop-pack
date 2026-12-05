import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { scanPptxNative } from "./native.js";

export interface ScanOptions {
  includeHidden?: boolean;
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

export async function scanPptx(targetPath: string, options: ScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const native = await scanPptxNative(bytes, options.safeMargin ?? DEFAULT_MARGIN, options.nativeWasmPath);
  const units = options.includeHidden === false
    ? native.units.filter((unit) => !unit.hidden)
    : native.units;
  const includedUnitIndexes = new Set(units.map((unit) => unit.index));
  const anomalies = native.anomalies.filter((anomaly) => includedUnitIndexes.has(anomaly.unitIndex));

  return {
    schemaVersion: "1.0.0",
    scanId: `slidex-${randomUUID()}`,
    domain: "slidex-ray",
    provider: native.provider,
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

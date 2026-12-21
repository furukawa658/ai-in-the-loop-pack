import type { DiffResult, NormalizedBox, ScanResult, XrayAnomaly } from "./types.js";

function shapeKey(anomaly: XrayAnomaly): string {
  return JSON.stringify([...anomaly.targetIds].sort());
}

function evidenceKey(anomaly: XrayAnomaly): string {
  return JSON.stringify(
    ["relationshipId", "numberingId", "anchor", "target", "kind", "part"]
      .flatMap((key) => key in anomaly.evidence ? [[key, anomaly.evidence[key]]] : [])
  );
}

function identityKey(anomaly: XrayAnomaly): string {
  return JSON.stringify([anomaly.unitIndex, anomaly.code, shapeKey(anomaly), evidenceKey(anomaly)]);
}

function intersectionOverUnion(left: NormalizedBox | undefined, right: NormalizedBox | undefined): number {
  if (!left || !right) {
    return 0;
  }

  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.w, right.x + right.w);
  const y2 = Math.min(left.y + left.h, right.y + right.h);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (intersection === 0) {
    return 0;
  }

  const union = left.w * left.h + right.w * right.h - intersection;
  return union > 0 ? intersection / union : 0;
}

function spatialMatch(previous: XrayAnomaly, current: XrayAnomaly): boolean {
  return previous.unitIndex === current.unitIndex
    && previous.code === current.code
    && evidenceKey(previous) === evidenceKey(current)
    && intersectionOverUnion(previous.region, current.region) >= 0.25;
}

export function diffScanResults(base: ScanResult, target: ScanResult): DiffResult {
  const matchedBase = new Set<string>();
  const matchedTarget = new Set<string>();
  const persisted: XrayAnomaly[] = [];

  for (const current of target.anomalies) {
    const match = base.anomalies.find((previous) => {
      if (matchedBase.has(previous.id)) {
        return false;
      }
      return identityKey(previous) === identityKey(current);
    });

    if (match) {
      matchedBase.add(match.id);
      matchedTarget.add(current.id);
      persisted.push(current);
    }
  }

  for (const current of target.anomalies) {
    if (matchedTarget.has(current.id)) {
      continue;
    }

    let bestMatch: XrayAnomaly | undefined;
    let bestIoU = 0;
    for (const previous of base.anomalies) {
      if (matchedBase.has(previous.id) || !spatialMatch(previous, current)) {
        continue;
      }
      const score = intersectionOverUnion(previous.region, current.region);
      if (score > bestIoU) {
        bestIoU = score;
        bestMatch = previous;
      }
    }

    if (bestMatch) {
      matchedBase.add(bestMatch.id);
      matchedTarget.add(current.id);
      persisted.push(current);
    }
  }

  const resolved = base.anomalies.filter((anomaly) => !matchedBase.has(anomaly.id));
  const regressed = target.anomalies.filter((anomaly) => !matchedTarget.has(anomaly.id));
  const introducedErrors = regressed.filter((anomaly) => anomaly.severity === "error").length;
  const targetErrors = target.summary.errorCount;
  const rollbackRecommended = targetErrors > base.summary.errorCount
    || introducedErrors > 0;

  return {
    schemaVersion: "1.0.0",
    baseScanId: base.scanId,
    targetScanId: target.scanId,
    resolved,
    persisted,
    regressed,
    rollbackRecommended,
    reason: rollbackRecommended
      ? "Target scan introduced a rollback-triggering regression."
      : "No rollback-triggering regression was detected."
  };
}

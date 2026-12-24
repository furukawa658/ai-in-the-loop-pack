import { diffScanResults, type DiffResult } from "@ai-in-the-loop/xray-core";
import type { ApiExport, TypescriptReport } from "./types.js";

export interface TypescriptDiff extends DiffResult {
  apiDrift: {
    added: ApiExport[];
    removed: ApiExport[];
    changed: Array<{ before: ApiExport; after: ApiExport }>;
  };
}

const key = (item: ApiExport): string => `${item.package}\n${item.entry}\n${item.name}`;

export function diffReports(base: TypescriptReport, target: TypescriptReport): TypescriptDiff {
  for (const report of [base, target]) {
    if (report?.provider !== "typescript-xray" || !Array.isArray(report.anomalies) || !Array.isArray(report.apiSurface)) {
      throw new Error("TSX_DIFF_INPUT: both inputs must be TYPESCRIPT-X-RAY scan reports.");
    }
  }
  const before = new Map(base.apiSurface.map((item) => [key(item), item]));
  const after = new Map(target.apiSurface.map((item) => [key(item), item]));
  const apiDrift: TypescriptDiff["apiDrift"] = {
    added: target.apiSurface.filter((item) => !before.has(key(item))),
    removed: base.apiSurface.filter((item) => !after.has(key(item))),
    changed: target.apiSurface.flatMap((item) => {
      const previous = before.get(key(item));
      return previous && (previous.signature !== item.signature || previous.kind !== item.kind) ? [{ before: previous, after: item }] : [];
    })
  };
  const result = diffScanResults(base, target);
  const breaking = apiDrift.removed.length + apiDrift.changed.length > 0;
  return {
    ...result,
    apiDrift,
    rollbackRecommended: result.rollbackRecommended || breaking,
    reason: breaking ? "Public exports were removed or changed." : result.reason
  };
}

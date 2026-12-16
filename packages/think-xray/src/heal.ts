import { diffScanResults, type DiffResult } from "@ai-in-the-loop/xray-core";
import { scanThink, type ThinkScanResult } from "./scanner.js";
import { ThinkSqliteStore } from "./store.js";

export interface ThinkHealResult {
  applied: number;
  actions: string[];
  before: ThinkScanResult;
  after: ThinkScanResult;
  diff: DiffResult;
}

export function healThink(workspaceRoot: string): ThinkHealResult {
  const before = scanThink(workspaceRoot);
  const actions: string[] = [];
  const loopOrStuck = before.anomalies.some((item) => item.code === "THINK-001" || item.code === "THINK-002");
  const needsCheckpoint = before.anomalies.some((item) => item.code === "THINK-005");
  const canPivot = loopOrStuck && before.activeHypothesisId !== null;
  if (canPivot || needsCheckpoint) {
    const store = new ThinkSqliteStore(workspaceRoot);
    try {
      if (canPivot) {
        store.rejectActiveHypothesis();
        actions.push(`Rejected active hypothesis ${before.activeHypothesisId}.`);
      }
      store.recordCheckpoint({
        progressSummary: canPivot || needsCheckpoint
          ? `THINK-X-RAY recovery checkpoint inserted after ${before.anomalies.map((item) => item.code).join(", ")}.`
          : "THINK-X-RAY manual checkpoint.",
        rejectedHypotheses: before.snapshot.hypotheses
          .filter((item) => item.status === "rejected" || item.failureCount >= 3 || item.id === before.activeHypothesisId)
          .map((item) => `${item.id}: ${item.statement}`),
        remainingRisks: before.anomalies.map((item) => item.message)
      });
      actions.push("Inserted a metacognitive recovery checkpoint.");
    } finally {
      store.close();
    }
  }
  const after = scanThink(workspaceRoot);
  return {
    applied: actions.length,
    actions,
    before,
    after,
    diff: diffScanResults(before, after)
  };
}

import { createHash } from "node:crypto";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { evaluateMetacognitiveRules } from "./rules.js";
import { ThinkSqliteStore } from "./store.js";
import type { CognitiveStatus, ThinkSessionSnapshot } from "./types.js";

export interface ThinkScanResult extends ScanResult {
  cognitiveStatus: CognitiveStatus;
  stepsSinceCheckpoint: number;
  anchorGoal: string | null;
  activeHypothesisId: string | null;
  snapshot: ThinkSessionSnapshot;
}

export function scanThink(workspaceRoot: string): ThinkScanResult {
  const store = new ThinkSqliteStore(workspaceRoot);
  try {
    const snapshot = store.loadSnapshot();
    const evaluation = evaluateMetacognitiveRules(snapshot);
    snapshot.status = evaluation.cognitiveStatus;
    const targetHash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
    const scannedAt = new Date().toISOString();
    const errorCount = evaluation.anomalies.filter((item) => item.severity === "error").length;
    const warningCount = evaluation.anomalies.filter((item) => item.severity === "warning").length;
    const infoCount = evaluation.anomalies.filter((item) => item.severity === "info").length;
    const checkpointStep = snapshot.lastCheckpoint?.stepCountAtCheckpoint ?? 0;
    return {
      schemaVersion: "1.0.0",
      scanId: `think-${targetHash.slice(0, 16)}`,
      domain: "think",
      provider: "think-xray",
      targetPath: store.workspaceRoot,
      targetHash,
      scannedAt,
      summary: { targetCount: 1, errorCount, warningCount, infoCount },
      units: [
        {
          index: 0,
          name: "THINK-X-RAY cognitive trace",
          hidden: false,
          sourcePath: store.databasePath,
          shapes: [],
          metrics: {
            cognitiveStatus: evaluation.cognitiveStatus,
            totalEditSteps: snapshot.totalEditSteps,
            stepsSinceCheckpoint: snapshot.totalEditSteps - checkpointStep
          }
        }
      ],
      anomalies: evaluation.anomalies,
      cognitiveStatus: evaluation.cognitiveStatus,
      stepsSinceCheckpoint: snapshot.totalEditSteps - checkpointStep,
      anchorGoal: snapshot.anchor?.goal ?? null,
      activeHypothesisId: snapshot.activeHypothesis?.id ?? null,
      snapshot
    };
  } finally {
    store.close();
  }
}

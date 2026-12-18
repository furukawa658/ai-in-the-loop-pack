import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { CognitiveStatus, ThinkSessionSnapshot } from "./types.js";

export interface RuleEvaluationOutput {
  anomalies: XrayAnomaly[];
  cognitiveStatus: CognitiveStatus;
}

function overlaps(leftStart: number, leftEnd: number, rightStart: number, rightEnd: number): boolean {
  return Math.max(leftStart, rightStart) - 10 <= Math.min(leftEnd, rightEnd) + 10;
}

function anomaly(
  snapshot: ThinkSessionSnapshot,
  code: string,
  severity: XrayAnomaly["severity"],
  message: string,
  targetIds: string[],
  evidence: XrayAnomaly["evidence"],
  remediationHint: string,
  line = 1
): XrayAnomaly {
  return {
    id: `${code}:${targetIds.join("|")}:${snapshot.totalEditSteps}:${snapshot.recentExecutions.length}`,
    code,
    severity,
    unitIndex: 0,
    targetIds,
    message,
    evidence,
    location: { line, column: 1 },
    remediationHint,
    review: { disposition: "ai_review", reason: "The finding describes a reasoning-process risk and requires agent re-evaluation." }
  };
}

export function evaluateMetacognitiveRules(snapshot: ThinkSessionSnapshot): RuleEvaluationOutput {
  const anomalies: XrayAnomaly[] = [];
  let looping = false;
  let drifting = false;
  let stuck = false;

  const recentEdits = snapshot.recentEdits.slice(-8);
  for (let index = 0; index <= recentEdits.length - 3; index += 1) {
    const first = recentEdits[index];
    const middle = recentEdits[index + 1];
    const last = recentEdits[index + 2];
    if (!first || !middle || !last) continue;
    if (
      first.filePath === middle.filePath
      && middle.filePath === last.filePath
      && overlaps(first.lineStart, first.lineEnd, middle.lineStart, middle.lineEnd)
      && overlaps(middle.lineStart, middle.lineEnd, last.lineStart, last.lineEnd)
      && first.contentHash === last.contentHash
      && first.contentHash !== middle.contentHash
    ) {
      looping = true;
      anomalies.push(anomaly(
        snapshot,
        "THINK-001",
        "error",
        `Oscillation loop detected in ${last.filePath}: the same edit state was restored within recent saves.`,
        [last.filePath],
        { filePath: last.filePath, lineStart: last.lineStart, lineEnd: last.lineEnd, pattern: "A-B-A" },
        "Stop editing the oscillating block, record a checkpoint, and register a different hypothesis.",
        last.lineStart
      ));
      break;
    }
  }

  const failedTail = snapshot.recentExecutions.slice(-3);
  if (
    failedTail.length === 3
    && failedTail.every((event) => event.exitCode !== 0)
    && failedTail[0]?.errorSignature === failedTail[1]?.errorSignature
    && failedTail[1]?.errorSignature === failedTail[2]?.errorSignature
  ) {
    stuck = true;
    const latest = failedTail[2];
    anomalies.push(anomaly(
      snapshot,
      "THINK-002",
      "error",
      `Tunnel vision detected: the same execution error failed 3 consecutive times on "${latest?.command ?? "unknown command"}".`,
      [snapshot.databasePath],
      {
        errorSignature: latest?.errorSignature ?? "",
        command: latest?.command ?? "",
        failureCount: 3,
        activeHypothesisId: snapshot.activeHypothesis?.id ?? null
      },
      (snapshot.activeHypothesis?.fallbackPlan
        ? `Execute the registered fallback plan: ${snapshot.activeHypothesis.fallbackPlan}`
        : "Register a fundamentally different hypothesis before changing code again.")
        + " If the Hyogi convene_ai_council tool is available, call it for independent opinions before retrying."
    ));
  }

  const tailEdits = snapshot.recentEdits.slice(-3);
  if (snapshot.anchor && snapshot.anchor.allowedPaths.length > 0 && tailEdits.length === 3) {
    const allowedPaths = snapshot.anchor.allowedPaths.map((value) => value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, ""));
    const inAllowedPath = (filePath: string): boolean => allowedPaths.some((allowed) =>
      allowed === "" || allowed === "." || filePath === allowed || filePath.startsWith(`${allowed}/`)
    );
    const outOfScope = tailEdits.filter((edit) => !inAllowedPath(edit.filePath));
    if (outOfScope.length === 3) {
      drifting = true;
      const latest = outOfScope[2];
      anomalies.push(anomaly(
        snapshot,
        "THINK-003",
        "warning",
        `Scope drift detected: the last 3 edits were outside [${snapshot.anchor.allowedPaths.join(", ")}].`,
        outOfScope.map((edit) => edit.filePath),
        { anchorId: snapshot.anchor.id, goal: snapshot.anchor.goal, allowedPaths: snapshot.anchor.allowedPaths },
        "Re-align with the anchored goal or explicitly update the anchor before continuing.",
        latest?.lineStart ?? 1
      ));
    }
  }

  const lastExecution = snapshot.recentExecutions.at(-1);
  const lastEdit = snapshot.recentEdits.at(-1);
  if (
    lastExecution?.exitCode !== undefined
    && lastExecution.exitCode !== 0
    && lastEdit
    && lastEdit.createdAt > lastExecution.createdAt
    && !lastEdit.hadPriorRead
  ) {
    anomalies.push(anomaly(
      snapshot,
      "THINK-004",
      "warning",
      `Blind edit detected in ${lastEdit.filePath} after a failed command without a prior read.`,
      [lastEdit.filePath],
      { command: lastExecution.command, exitCode: lastExecution.exitCode, filePath: lastEdit.filePath },
      "Read the failing context and update the hypothesis before applying another patch.",
      lastEdit.lineStart
    ));
  }

  const checkpointStep = snapshot.lastCheckpoint?.stepCountAtCheckpoint ?? 0;
  const stepsSinceCheckpoint = snapshot.totalEditSteps - checkpointStep;
  if (stepsSinceCheckpoint >= 8) {
    drifting = true;
    anomalies.push(anomaly(
      snapshot,
      "THINK-005",
      "warning",
      `Context amnesia risk: ${stepsSinceCheckpoint} edit steps elapsed since the last checkpoint.`,
      [snapshot.databasePath],
      { totalEditSteps: snapshot.totalEditSteps, checkpointStep, stepsSinceCheckpoint },
      "Record a checkpoint with verified progress, rejected hypotheses, and remaining risks."
    ));
  }

  if (snapshot.anchor?.taskKind === "fix") {
    const premature = [...snapshot.recentEdits]
      .reverse()
      .find((edit) => edit.isNewFile && /(?:abstract|factory|interface|base|provider)/i.test(edit.filePath));
    if (premature) {
      drifting = true;
      anomalies.push(anomaly(
        snapshot,
        "THINK-006",
        "info",
        `Premature abstraction suspected: new file ${premature.filePath} was created during a fix task.`,
        [premature.filePath],
        { taskKind: snapshot.anchor.taskKind, filePath: premature.filePath, isNewFile: true },
        "Verify that a localized fix cannot satisfy the anchored goal before adding structure.",
        premature.lineStart
      ));
    }
  }

  return {
    anomalies,
    cognitiveStatus: looping ? "LOOPING" : stuck ? "STUCK" : drifting ? "DRIFTING" : "HEALTHY"
  };
}

import type { TaskKind } from "./types.js";
import { scanThink, type ThinkScanResult } from "./scanner.js";
import { ThinkSqliteStore } from "./store.js";

const taskKinds = new Set<TaskKind>(["fix", "feature", "refactor", "docs", "chore"]);

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} must be a non-empty string`);
  return value.trim();
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).map((item) => item.trim()).filter(Boolean) : [];
}

export function anchorWorkspace(root: string, input: Record<string, unknown>): unknown {
  const taskKind = requiredString(input.taskKind, "taskKind") as TaskKind;
  if (!taskKinds.has(taskKind)) throw new Error("taskKind is invalid");
  const store = new ThinkSqliteStore(root);
  try {
    return {
      ok: true,
      anchor: store.setAnchor({
        goal: requiredString(input.goal, "goal"),
        taskKind,
        allowedPaths: stringArray(input.allowedPaths),
        invariants: stringArray(input.invariants)
      })
    };
  } finally {
    store.close();
  }
}

export function registerHypothesis(root: string, input: Record<string, unknown>): unknown {
  const store = new ThinkSqliteStore(root);
  try {
    return {
      ok: true,
      hypothesis: store.registerHypothesis({
        statement: requiredString(input.statement, "statement"),
        verificationPlan: requiredString(input.verificationPlan, "verificationPlan"),
        fallbackPlan: requiredString(input.fallbackPlan, "fallbackPlan")
      })
    };
  } finally {
    store.close();
  }
}

export function recordEvent(root: string, input: Record<string, unknown>): ThinkScanResult {
  const eventType = requiredString(input.eventType, "eventType");
  const store = new ThinkSqliteStore(root);
  try {
    if (eventType === "edit") {
      store.recordEdit({
        filePath: requiredString(input.filePath, "filePath"),
        lineStart: typeof input.lineStart === "number" ? input.lineStart : 1,
        lineEnd: typeof input.lineEnd === "number" ? input.lineEnd : 1,
        contentSnippet: typeof input.contentSnippet === "string" ? input.contentSnippet : "",
        hadPriorRead: input.hadPriorRead === true,
        isNewFile: input.isNewFile === true
      });
    } else if (eventType === "execution") {
      store.recordExecution({
        command: requiredString(input.command, "command"),
        exitCode: typeof input.exitCode === "number" ? input.exitCode : 1,
        errorOutput: typeof input.errorOutput === "string" ? input.errorOutput : ""
      });
    } else {
      throw new Error("eventType must be edit or execution");
    }
  } finally {
    store.close();
  }
  return scanThink(root);
}

export function recordCheckpoint(root: string, input: Record<string, unknown>): unknown {
  const store = new ThinkSqliteStore(root);
  try {
    return {
      ok: true,
      checkpoint: store.recordCheckpoint({
        progressSummary: requiredString(input.progressSummary, "progressSummary"),
        rejectedHypotheses: stringArray(input.rejectedHypotheses),
        remainingRisks: stringArray(input.remainingRisks)
      })
    };
  } finally {
    store.close();
  }
}

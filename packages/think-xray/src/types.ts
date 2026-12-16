export type CognitiveStatus = "HEALTHY" | "DRIFTING" | "LOOPING" | "STUCK";
export type TaskKind = "fix" | "feature" | "refactor" | "docs" | "chore";

export interface TaskAnchor {
  id: string;
  goal: string;
  taskKind: TaskKind;
  allowedPaths: string[];
  invariants: string[];
  createdAt: string;
}

export interface HypothesisRecord {
  id: string;
  statement: string;
  verificationPlan: string;
  fallbackPlan: string;
  status: "active" | "confirmed" | "rejected";
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EditEvent {
  id: number;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  contentHash: string;
  hadPriorRead: boolean;
  isNewFile: boolean;
  createdAt: string;
}

export interface ExecutionEvent {
  id: number;
  command: string;
  exitCode: number;
  errorSignature: string;
  summary: string;
  createdAt: string;
}

export interface CheckpointRecord {
  id: number;
  stepCountAtCheckpoint: number;
  progressSummary: string;
  rejectedHypotheses: string[];
  remainingRisks: string[];
  createdAt: string;
}

export interface ThinkSessionSnapshot {
  workspaceRoot: string;
  databasePath: string;
  status: CognitiveStatus;
  anchor: TaskAnchor | null;
  activeHypothesis: HypothesisRecord | null;
  hypotheses: HypothesisRecord[];
  recentEdits: EditEvent[];
  recentExecutions: ExecutionEvent[];
  lastCheckpoint: CheckpointRecord | null;
  totalEditSteps: number;
}

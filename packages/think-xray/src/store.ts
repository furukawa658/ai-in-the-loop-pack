import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  CheckpointRecord,
  EditEvent,
  ExecutionEvent,
  HypothesisRecord,
  TaskAnchor,
  TaskKind,
  ThinkSessionSnapshot
} from "./types.js";

function text(row: Record<string, unknown>, key: string): string {
  return String(row[key] ?? "");
}

function parseStringArray(row: Record<string, unknown>, key: string): string[] {
  const parsed: unknown = JSON.parse(text(row, key) || "[]");
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

function insideWorkspace(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function timestamp(): string {
  return new Date().toISOString();
}

function redactSensitive(value: string): string {
  return value
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\-/=]+/gi, "$1<redacted>")
    .replace(/((?:--?)(?:token|password|secret|api[-_]?key|pat|credential)(?:\s+|=))\S+/gi, "$1<redacted>")
    .replace(/([?&](?:token|key|secret|api[-_]?key)=)[^&\s]+/gi, "$1<redacted>")
    .replace(/([A-Za-z_]*(?:TOKEN|PASSWORD|SECRET|API_KEY|PAT)=)[^\s&]+/g, "$1<redacted>")
    .replace(/(https?:\/\/)[^/@\s:]+:[^/@\s]+@/gi, "$1<redacted>:<redacted>@");
}

export interface RecordEditInput {
  filePath: string;
  lineStart: number;
  lineEnd: number;
  contentSnippet: string;
  hadPriorRead: boolean;
  isNewFile?: boolean;
}

export interface RecordExecutionInput {
  command: string;
  exitCode: number;
  errorOutput: string;
}

export class ThinkSqliteStore {
  readonly workspaceRoot: string;
  readonly databasePath: string;
  private readonly database: DatabaseSync;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    const databaseDirectory = path.join(this.workspaceRoot, ".xray");
    mkdirSync(databaseDirectory, { recursive: true });
    this.databasePath = path.join(databaseDirectory, "think-xray.sqlite");
    this.database = new DatabaseSync(this.databasePath);
    this.initialize();
  }

  private initialize(): void {
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS anchors (
        id TEXT PRIMARY KEY,
        goal TEXT NOT NULL,
        task_kind TEXT NOT NULL,
        allowed_paths_json TEXT NOT NULL,
        invariants_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS hypotheses (
        id TEXT PRIMARY KEY,
        statement TEXT NOT NULL,
        verification_plan TEXT NOT NULL,
        fallback_plan TEXT NOT NULL,
        status TEXT NOT NULL,
        failure_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS edit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        had_prior_read INTEGER NOT NULL,
        is_new_file INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS execution_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        command TEXT NOT NULL,
        exit_code INTEGER NOT NULL,
        error_signature TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        step_count INTEGER NOT NULL,
        progress_summary TEXT NOT NULL,
        rejected_json TEXT NOT NULL,
        risks_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS edit_events_created_at ON edit_events(created_at);
      CREATE INDEX IF NOT EXISTS execution_events_created_at ON execution_events(created_at);
    `);
  }

  private nextEventTimestamp(): string {
    const row = this.database.prepare(`
      SELECT MAX(created_at) AS latest FROM (
        SELECT created_at FROM edit_events
        UNION ALL
        SELECT created_at FROM execution_events
      )
    `).get() as Record<string, unknown> | undefined;
    const latest = row ? Date.parse(text(row, "latest")) : Number.NaN;
    return new Date(Math.max(Date.now(), Number.isFinite(latest) ? latest + 1 : 0)).toISOString();
  }

  private pruneOldEvents(): void {
    this.database.exec(`
      DELETE FROM edit_events WHERE id NOT IN (SELECT id FROM edit_events ORDER BY id DESC LIMIT 5000);
      DELETE FROM execution_events WHERE id NOT IN (SELECT id FROM execution_events ORDER BY id DESC LIMIT 2000);
      DELETE FROM checkpoints WHERE id NOT IN (SELECT id FROM checkpoints ORDER BY id DESC LIMIT 200);
      DELETE FROM hypotheses WHERE status <> 'active' AND id NOT IN (SELECT id FROM hypotheses ORDER BY rowid DESC LIMIT 200);
      DELETE FROM anchors WHERE id NOT IN (SELECT id FROM anchors ORDER BY rowid DESC LIMIT 100);
    `);
  }

  setAnchor(input: { goal: string; taskKind: TaskKind; allowedPaths: string[]; invariants: string[] }): TaskAnchor {
    const now = timestamp();
    const anchor: TaskAnchor = {
      id: `anchor_${randomUUID()}`,
      goal: input.goal.trim(),
      taskKind: input.taskKind,
      allowedPaths: input.allowedPaths.map((value) => value.trim()).filter(Boolean),
      invariants: input.invariants.map((value) => value.trim()).filter(Boolean),
      createdAt: now
    };
    this.database.prepare(`
      INSERT INTO anchors (id, goal, task_kind, allowed_paths_json, invariants_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(anchor.id, anchor.goal, anchor.taskKind, JSON.stringify(anchor.allowedPaths), JSON.stringify(anchor.invariants), now);
    return anchor;
  }

  registerHypothesis(input: { statement: string; verificationPlan: string; fallbackPlan: string }): HypothesisRecord {
    const now = timestamp();
    this.database.prepare("UPDATE hypotheses SET status = 'rejected', updated_at = ? WHERE status = 'active'").run(now);
    const record: HypothesisRecord = {
      id: `hypothesis_${randomUUID()}`,
      statement: input.statement.trim(),
      verificationPlan: input.verificationPlan.trim(),
      fallbackPlan: input.fallbackPlan.trim(),
      status: "active",
      failureCount: 0,
      createdAt: now,
      updatedAt: now
    };
    this.database.prepare(`
      INSERT INTO hypotheses (id, statement, verification_plan, fallback_plan, status, failure_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.statement,
      record.verificationPlan,
      record.fallbackPlan,
      record.status,
      0,
      record.createdAt,
      record.updatedAt
    );
    return record;
  }

  rejectActiveHypothesis(): number {
    return Number(this.database.prepare("UPDATE hypotheses SET status = 'rejected', updated_at = ? WHERE status = 'active'").run(timestamp()).changes);
  }

  recordEdit(input: RecordEditInput): EditEvent {
    const resolved = path.resolve(this.workspaceRoot, input.filePath);
    if (!insideWorkspace(this.workspaceRoot, resolved)) {
      throw new Error("filePath must stay inside the workspace");
    }
    const filePath = path.relative(this.workspaceRoot, resolved).replaceAll("\\", "/") || ".";
    const contentHash = createHash("sha256").update(input.contentSnippet).digest("hex").slice(0, 20);
    const now = this.nextEventTimestamp();
    const result = this.database.prepare(`
      INSERT INTO edit_events (file_path, line_start, line_end, content_hash, had_prior_read, is_new_file, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(filePath, Math.max(1, input.lineStart), Math.max(input.lineStart, input.lineEnd), contentHash, input.hadPriorRead ? 1 : 0, input.isNewFile ? 1 : 0, now);
    this.pruneOldEvents();
    return {
      id: Number(result.lastInsertRowid),
      filePath,
      lineStart: Math.max(1, input.lineStart),
      lineEnd: Math.max(input.lineStart, input.lineEnd),
      contentHash,
      hadPriorRead: input.hadPriorRead,
      isNewFile: input.isNewFile === true,
      createdAt: now
    };
  }

  recordExecution(input: RecordExecutionInput): ExecutionEvent {
    const now = this.nextEventTimestamp();
    const command = redactSensitive(input.command);
    const normalized = redactSensitive(input.errorOutput)
      .replaceAll(this.workspaceRoot, "<workspace>")
      .replace(/:\d+:\d+/g, ":LINE:COL")
      .replace(/[0-9a-f]{8,}/gi, "HEX")
      .replaceAll("\\", "/")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 2000);
    const errorSignature = input.exitCode === 0
      ? "OK"
      : createHash("sha256").update(normalized || `exit-${input.exitCode}`).digest("hex").slice(0, 20);
    const summary = normalized.slice(0, 240);
    const result = this.database.prepare(`
      INSERT INTO execution_events (command, exit_code, error_signature, summary, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(command, input.exitCode, errorSignature, summary, now);

    const active = this.database.prepare("SELECT * FROM hypotheses WHERE status = 'active' ORDER BY rowid DESC LIMIT 1").get() as Record<string, unknown> | undefined;
    if (active && input.exitCode !== 0) {
      this.database.prepare("UPDATE hypotheses SET failure_count = failure_count + 1, updated_at = ? WHERE id = ?").run(now, text(active, "id"));
    } else if (active && redactSensitive(text(active, "verification_plan")) === command.trim()) {
      this.database.prepare("UPDATE hypotheses SET status = 'confirmed', updated_at = ? WHERE id = ?").run(now, text(active, "id"));
    }
    this.pruneOldEvents();

    return {
      id: Number(result.lastInsertRowid),
      command,
      exitCode: input.exitCode,
      errorSignature,
      summary,
      createdAt: now
    };
  }

  recordCheckpoint(input: { progressSummary: string; rejectedHypotheses: string[]; remainingRisks: string[] }): CheckpointRecord {
    const total = this.database.prepare("SELECT COALESCE(MAX(id), 0) AS step FROM edit_events").get() as Record<string, unknown>;
    const stepCountAtCheckpoint = Number(total.step ?? 0);
    const now = timestamp();
    const result = this.database.prepare(`
      INSERT INTO checkpoints (step_count, progress_summary, rejected_json, risks_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(stepCountAtCheckpoint, input.progressSummary.trim(), JSON.stringify(input.rejectedHypotheses), JSON.stringify(input.remainingRisks), now);
    this.pruneOldEvents();
    return {
      id: Number(result.lastInsertRowid),
      stepCountAtCheckpoint,
      progressSummary: input.progressSummary.trim(),
      rejectedHypotheses: [...input.rejectedHypotheses],
      remainingRisks: [...input.remainingRisks],
      createdAt: now
    };
  }

  loadSnapshot(): ThinkSessionSnapshot {
    const anchorRow = this.database.prepare("SELECT * FROM anchors ORDER BY rowid DESC LIMIT 1").get() as Record<string, unknown> | undefined;
    const anchor: TaskAnchor | null = anchorRow ? {
      id: text(anchorRow, "id"),
      goal: text(anchorRow, "goal"),
      taskKind: text(anchorRow, "task_kind") as TaskKind,
      allowedPaths: parseStringArray(anchorRow, "allowed_paths_json"),
      invariants: parseStringArray(anchorRow, "invariants_json"),
      createdAt: text(anchorRow, "created_at")
    } : null;

    const hypothesisRows = this.database.prepare("SELECT * FROM hypotheses ORDER BY rowid DESC LIMIT 20").all() as Record<string, unknown>[];
    const hypotheses: HypothesisRecord[] = hypothesisRows.map((row) => ({
      id: text(row, "id"),
      statement: text(row, "statement"),
      verificationPlan: text(row, "verification_plan"),
      fallbackPlan: text(row, "fallback_plan"),
      status: text(row, "status") as HypothesisRecord["status"],
      failureCount: Number(row.failure_count ?? 0),
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at")
    }));

    const editRows = this.database.prepare("SELECT * FROM edit_events ORDER BY id DESC LIMIT 30").all() as Record<string, unknown>[];
    const recentEdits: EditEvent[] = editRows.reverse().map((row) => ({
      id: Number(row.id),
      filePath: text(row, "file_path"),
      lineStart: Number(row.line_start),
      lineEnd: Number(row.line_end),
      contentHash: text(row, "content_hash"),
      hadPriorRead: Number(row.had_prior_read) === 1,
      isNewFile: Number(row.is_new_file) === 1,
      createdAt: text(row, "created_at")
    }));

    const executionRows = this.database.prepare("SELECT * FROM execution_events ORDER BY id DESC LIMIT 20").all() as Record<string, unknown>[];
    const recentExecutions: ExecutionEvent[] = executionRows.reverse().map((row) => ({
      id: Number(row.id),
      command: text(row, "command"),
      exitCode: Number(row.exit_code),
      errorSignature: text(row, "error_signature"),
      summary: text(row, "summary"),
      createdAt: text(row, "created_at")
    }));

    const checkpointRow = this.database.prepare("SELECT * FROM checkpoints ORDER BY id DESC LIMIT 1").get() as Record<string, unknown> | undefined;
    const lastCheckpoint: CheckpointRecord | null = checkpointRow ? {
      id: Number(checkpointRow.id),
      stepCountAtCheckpoint: Number(checkpointRow.step_count),
      progressSummary: text(checkpointRow, "progress_summary"),
      rejectedHypotheses: parseStringArray(checkpointRow, "rejected_json"),
      remainingRisks: parseStringArray(checkpointRow, "risks_json"),
      createdAt: text(checkpointRow, "created_at")
    } : null;
    const total = this.database.prepare("SELECT COALESCE(MAX(id), 0) AS step FROM edit_events").get() as Record<string, unknown>;

    return {
      workspaceRoot: this.workspaceRoot,
      databasePath: this.databasePath,
      status: "HEALTHY",
      anchor,
      activeHypothesis: hypotheses.find((record) => record.status === "active") ?? null,
      hypotheses,
      recentEdits,
      recentExecutions,
      lastCheckpoint,
      totalEditSteps: Number(total.step ?? 0)
    };
  }

  close(): void {
    this.database.close();
  }
}

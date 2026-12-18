import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { healThink } from "../src/heal.js";
import { scanThink } from "../src/scanner.js";
import { ThinkSqliteStore } from "../src/store.js";

async function fixture(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "think-xray-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function edit(store: ThinkSqliteStore, filePath: string, contentSnippet: string, lineStart = 1, options: { hadPriorRead?: boolean; isNewFile?: boolean } = {}): void {
  store.recordEdit({
    filePath,
    lineStart,
    lineEnd: lineStart + 5,
    contentSnippet,
    hadPriorRead: options.hadPriorRead ?? true,
    isNewFile: options.isNewFile ?? false
  });
}

test("reports a healthy clean session", async (t) => {
  const root = await fixture(t);
  const result = scanThink(root);
  assert.equal(result.provider, "think-xray");
  assert.equal(result.cognitiveStatus, "HEALTHY");
  assert.deepEqual(result.anomalies, []);
});

test("THINK-001 detects A-B-A oscillation", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    edit(store, "src/service.ts", "const value = 1;");
    edit(store, "src/service.ts", "const value = 2;");
    edit(store, "src/service.ts", "const value = 1;");
  } finally {
    store.close();
  }
  const result = scanThink(root);
  assert.equal(result.cognitiveStatus, "LOOPING");
  assert.ok(result.anomalies.some((item) => item.code === "THINK-001" && item.location?.line === 1));
});

test("THINK-002 detects three normalized identical failures", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.registerHypothesis({ statement: "Parser drops empty tokens", verificationPlan: "npm test", fallbackPlan: "Inspect raw tokens" });
    for (let index = 1; index <= 3; index += 1) {
      store.recordExecution({ command: "npm test", exitCode: 1, errorOutput: `TypeError at parser.ts:${10 + index}:5 unexpected token` });
    }
  } finally {
    store.close();
  }
  const result = scanThink(root);
  assert.equal(result.cognitiveStatus, "STUCK");
  const finding = result.anomalies.find((item) => item.code === "THINK-002");
  assert.match(finding?.remediationHint ?? "", /Inspect raw tokens/);
  assert.match(finding?.remediationHint ?? "", /convene_ai_council/);
});

test("THINK-003 detects three consecutive out-of-scope edits", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.setAnchor({ goal: "Fix auth expiry", taskKind: "fix", allowedPaths: ["src/auth/"] , invariants: ["Keep JWT claims stable"] });
    edit(store, "src/billing/invoice.ts", "one");
    edit(store, "src/ui/nav.ts", "two");
    edit(store, "src/db/pool.ts", "three");
  } finally {
    store.close();
  }
  const result = scanThink(root);
  assert.equal(result.cognitiveStatus, "DRIFTING");
  assert.ok(result.anomalies.some((item) => item.code === "THINK-003"));
});

test("THINK-003 enforces path segment boundaries", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.setAnchor({ goal: "Fix source", taskKind: "fix", allowedPaths: ["src"] , invariants: [] });
    edit(store, "src-other/a.ts", "one");
    edit(store, "src-other/b.ts", "two");
    edit(store, "src-other/c.ts", "three");
  } finally {
    store.close();
  }
  assert.ok(scanThink(root).anomalies.some((item) => item.code === "THINK-003"));
});

test("THINK-004 detects an unread blind edit after a failed command", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.recordExecution({ command: "npm run build", exitCode: 2, errorOutput: "TS2322 type mismatch" });
    edit(store, "src/config.ts", "export const value = 1;", 12, { hadPriorRead: false });
  } finally {
    store.close();
  }
  assert.ok(scanThink(root).anomalies.some((item) => item.code === "THINK-004"));
});

test("THINK-005 detects context amnesia and heal clears it", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    for (let index = 1; index <= 8; index += 1) {
      edit(store, `src/module-${index}.ts`, `export const value = ${index};`);
    }
  } finally {
    store.close();
  }
  assert.ok(scanThink(root).anomalies.some((item) => item.code === "THINK-005"));
  const healed = healThink(root);
  assert.ok(healed.applied > 0);
  assert.equal(healed.after.anomalies.some((item) => item.code === "THINK-005"), false);
  assert.equal(healed.after.stepsSinceCheckpoint, 0);
});

test("THINK-006 flags a newly created abstraction during a fix", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.setAnchor({ goal: "Fix null parser", taskKind: "fix", allowedPaths: ["src/"] , invariants: [] });
    edit(store, "src/ParserAbstractFactory.ts", "export interface ParserFactory {}", 1, { isNewFile: true });
  } finally {
    store.close();
  }
  assert.ok(scanThink(root).anomalies.some((item) => item.code === "THINK-006"));
});

test("redacts secret-like command and error values before persistence", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    store.recordExecution({
      command: "deploy --token=secret-value --password hidden-value",
      exitCode: 1,
      errorOutput: "Authorization: Bearer abcdef123456 /api?api_key=secret-value"
    });
    const snapshot = store.loadSnapshot();
    assert.doesNotMatch(snapshot.recentExecutions[0]?.command ?? "", /secret-value|hidden-value/);
    assert.doesNotMatch(snapshot.recentExecutions[0]?.summary ?? "", /abcdef123456|secret-value/);
  } finally {
    store.close();
  }
});

test("rejects workspace escapes and confirms a hypothesis only after its exact verification command succeeds", async (t) => {
  const root = await fixture(t);
  const store = new ThinkSqliteStore(root);
  try {
    assert.throws(() => edit(store, "../outside.ts", "outside"), /inside the workspace/);
    edit(store, "..cache/state.ts", "inside");
    store.registerHypothesis({ statement: "Missing await", verificationPlan: "node --test", fallbackPlan: "Inspect lock release" });
    store.recordExecution({ command: "npm test", exitCode: 0, errorOutput: "" });
    assert.equal(store.loadSnapshot().activeHypothesis?.status, "active");
    store.recordExecution({ command: "node --test", exitCode: 0, errorOutput: "" });
    assert.equal(store.loadSnapshot().activeHypothesis, null);
    assert.equal(store.loadSnapshot().hypotheses[0]?.status, "confirmed");
  } finally {
    store.close();
  }
});

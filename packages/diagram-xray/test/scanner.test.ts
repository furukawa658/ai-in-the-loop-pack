import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { diagramxCompose } from "../src/composer.js";
import { repairDiagram, scanDiagram } from "../src/scanner.js";

test("DIAGRAM-X-RAY detects and repairs Mermaid defects", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-"));
  try {
    const target = path.join(directory, "architecture.mmd");
    await writeFile(target, `graph LR\nA[Input / source] ---> B[Validate] --> C[Save]\nA[Duplicate]\nD[4]\nE[5]\nF[6]\nG[7]\nH[8]\n`, "utf8");
    const before = await scanDiagram(target);
    assert.ok(before.anomalies.some((item) => item.code === "DIAG-001"));
    assert.ok(before.anomalies.some((item) => item.code === "DIAG-002"));
    assert.ok(before.anomalies.some((item) => item.code === "DIAG-003"));
    assert.ok(before.anomalies.some((item) => item.code === "DIAG-004"));
    const repair = await repairDiagram(target);
    assert.equal(repair.modified, true);
    assert.equal(repair.after.anomalies.some((item) => item.code === "DIAG-001"), false);
    assert.equal(repair.after.anomalies.some((item) => item.code === "DIAG-004"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("DIAGRAM-X-RAY scans only Mermaid fences and preserves Markdown source lines", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-markdown-"));
  try {
    const target = path.join(directory, "diagram.md");
    await writeFile(target, [
      "# Architecture",
      "",
      "```js",
      "A[Input / source] ---> B[Save]",
      "```",
      "",
      "```mermaid",
      "graph LR",
      "A[Input / source] ---> B[Save]",
      "```"
    ].join("\n"), "utf8");

    const before = await scanDiagram(target);
    const arrow = before.anomalies.find((item) => item.code === "DIAG-004" && item.severity === "error");
    assert.ok(arrow);
    assert.equal(arrow.location?.line, 9);
    assert.equal(before.anomalies.filter((item) => item.code === "DIAG-001").length, 1);
    const diagramUnit = before.units[0];
    assert.ok(diagramUnit?.metrics?.diagramTargetId);
    assert.equal(diagramUnit?.metrics?.diagramTargetId, arrow.evidence.diagramTargetId);
    assert.equal(arrow.targetIds[0], diagramUnit?.metrics?.diagramTargetId);

    const repaired = await repairDiagram(target);
    assert.equal(repaired.modified, true);
    assert.equal(repaired.after.anomalies.some((item) => item.code === "DIAG-001"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("DIAGRAM-X-RAY detects SVG overflow and collisions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-svg-"));
  try {
    const target = path.join(directory, "labels.svg");
    await writeFile(target, `<svg viewBox="0 0 100 100"><text x="90" y="20" font-size="20">Overflow</text><text x="91" y="21" font-size="20">Overlap</text></svg>`, "utf8");
    const result = await scanDiagram(target);
    assert.ok(result.anomalies.some((item) => item.code === "DIAG-005"));
    assert.ok(result.anomalies.some((item) => item.code === "DIAG-006"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("DIAGRAM-X-RAY composes deterministic crossing-minimized Mermaid", () => {
  const input = {
    format: "mermaid" as const,
    intent: "architecture" as const,
    groups: [
      { id: "entry", label: "Entry", tier: 0 },
      { id: "core", label: "Core", tier: 1 }
    ],
    nodes: [
      { id: "gateway_b", label: "Gateway B", groupId: "entry" },
      { id: "gateway_a", label: "Gateway A", groupId: "entry" },
      { id: "service_b", label: "Service B", groupId: "core" },
      { id: "service_a", label: "Service A", groupId: "core" }
    ],
    edges: [
      { from: "gateway_a", to: "service_b", kind: "sync" as const },
      { from: "gateway_b", to: "service_a", kind: "sync" as const }
    ]
  };

  const first = diagramxCompose(input);
  const second = diagramxCompose(input);

  assert.equal(first.status, "compiled");
  assert.equal(first.artifact, second.artifact);
  assert.equal(first.metrics.direction, "TD");
  assert.equal(first.metrics.estimatedCrossings, 0);
  assert.equal(first.selfScan.passed, true);
  assert.match(first.artifact, /Gateway B/);
  assert.match(first.artifact, /flowchart TD/);
});

test("DIAGRAM-X-RAY blocks overcrowded diagrams with split groups", () => {
  const nodes = Array.from({ length: 19 }, (_, index) => ({
    id: `node_${index}`,
    label: `Node ${index}`,
    groupId: index < 10 ? "first" : "second"
  }));

  const result = diagramxCompose({
    format: "mermaid",
    maxNodesPerDiagram: 18,
    groups: [
      { id: "first", label: "First" },
      { id: "second", label: "Second" }
    ],
    nodes,
    edges: []
  });

  assert.equal(result.status, "split_required");
  assert.equal(result.artifact, "");
  assert.equal(result.advisories[0]?.code, "COMPOSE-NODE-LIMIT-EXCEEDED");
  assert.equal(result.advisories[0]?.suggestedSplitGroups?.length, 2);
});

test("DIAGRAM-X-RAY rejects ambiguous compose references", () => {
  assert.throws(() => diagramxCompose({
    format: "mermaid",
    nodes: [
      { id: "same", label: "First" },
      { id: "same", label: "Second" }
    ],
    edges: []
  }), /Duplicate node id/);

  assert.throws(() => diagramxCompose({
    format: "mermaid",
    nodes: [{ id: "known", label: "Known" }],
    edges: [{ from: "known", to: "missing" }]
  }), /Unknown node reference/);

  assert.throws(() => diagramxCompose({
    format: "mermaid",
    nodes: [{ id: "first", label: "First" }, { id: "second", label: "Second" }],
    edges: [
      { from: "first", to: "second" },
      { from: "first", to: "second" }
    ]
  }), /Duplicate edge/);
});

test("DIAGRAM-X-RAY isolates cycles and safely encodes labels", () => {
  const result = diagramxCompose({
    format: "mermaid",
    nodes: [
      { id: "client", label: "利用者 \"管理者\"", role: "actor" },
      { id: "api", label: "認証・認可API", emphasis: "primary" },
      { id: "database", label: "利用者データベース", role: "datastore" }
    ],
    edges: [
      { from: "client", to: "api", label: "要求/応答", kind: "sync" },
      { from: "api", to: "database", kind: "data" },
      { from: "database", to: "client", label: "再試行", kind: "fallback" }
    ]
  });

  assert.equal(result.status, "compiled");
  assert.equal(result.metrics.backEdgeCount, 1);
  assert.equal(result.selfScan.passed, true);
  assert.match(result.artifact, /&quot;管理者&quot;/);
  assert.match(result.artifact, /認証・認可API/);
  assert.match(result.artifact, /class api primary/);
});

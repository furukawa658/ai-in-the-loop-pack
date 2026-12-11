import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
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

test("DIAGRAM-X-RAY composes clean deterministic draw.io XML", () => {
  const input = {
    format: "drawio" as const,
    intent: "architecture" as const,
    groups: [{ id: "backend", label: "Backend", tier: 1 }],
    nodes: [
      { id: "client", label: "利用者", role: "actor" as const },
      { id: "api", label: "認証・認可ゲートウェイ", role: "process" as const, groupId: "backend" },
      { id: "database", label: "利用者DB", role: "datastore" as const, groupId: "backend" }
    ],
    edges: [
      { from: "client", to: "api", label: "HTTPS", kind: "sync" as const },
      { from: "api", to: "database", label: "参照", kind: "data" as const },
      { from: "api", to: "client", label: "再試行", kind: "fallback" as const }
    ]
  };

  const first = diagramxCompose(input);
  const second = diagramxCompose(input);
  assert.equal(first.status, "compiled");
  assert.equal(first.artifact, second.artifact);
  assert.match(first.artifact, /<mxGraphModel/);
  assert.match(first.artifact, /id="grp_backend"/);
  assert.equal(first.selfScan.passed, true);
  assert.equal(first.selfScan.remainingFindings.length, 0);
});

test("DIAGRAM-X-RAY scans compressed draw.io and draw.io SVG wrappers", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-drawio-formats-"));
  try {
    const model = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="A" vertex="1" parent="1"><mxGeometry x="20" y="20" width="10" height="60" as="geometry"/></mxCell><mxCell id="b" value="B" vertex="1" parent="1"><mxGeometry x="220" y="20" width="120" height="60" as="geometry"/></mxCell><mxCell id="edge" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>`;
    const encoded = Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(model), "utf8"))).toString("base64");
    const rawEncoded = Buffer.from(deflateRawSync(Buffer.from(model, "utf8"))).toString("base64");
    const mxfile = `<?xml version="1.0" encoding="UTF-8"?><mxfile host="test"><diagram id="page-1" name="Page-1">${encoded}</diagram></mxfile>`;
    const rawMxfile = `<?xml version="1.0" encoding="UTF-8"?><mxfile host="test"><diagram id="page-1" name="Page-1">${rawEncoded}</diagram></mxfile>`;
    const compressed = path.join(directory, "compressed.drawio");
    const rawCompressed = path.join(directory, "raw-compressed.drawio");
    const wrapped = path.join(directory, "wrapped.drawio.svg");
    const urlWrapped = path.join(directory, "url-wrapped.drawio.svg");
    await writeFile(compressed, mxfile, "utf8");
    await writeFile(rawCompressed, rawMxfile, "utf8");
    const escaped = mxfile.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    await writeFile(wrapped, `<svg viewBox="0 0 400 200" content="${escaped}"></svg>`, "utf8");
    await writeFile(urlWrapped, `<svg viewBox="0 0 400 200" content="${encodeURIComponent(mxfile)}"></svg>`, "utf8");

    assert.equal((await scanDiagram(compressed)).summary.errorCount, 0);
    assert.equal((await scanDiagram(rawCompressed)).summary.errorCount, 0);
    assert.equal((await scanDiagram(wrapped)).summary.errorCount, 0);
    assert.equal((await scanDiagram(urlWrapped)).summary.errorCount, 0);
    assert.equal((await repairDiagram(urlWrapped)).modified, true);
    assert.match(await readFile(urlWrapped, "utf8"), /content="%3C/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("DIAGRAM-X-RAY exposes draw.io integrity and review rules 001 through 009", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-drawio-rules-"));
  try {
    const target = path.join(directory, "all-rules.drawio");
    await writeFile(target, `<?xml version="1.0"?><mxfile><diagram id="rules" name="Rules"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="A" style="fontSize=12;" vertex="1" parent="1"><mxGeometry x="10" y="10" width="60" height="40" as="geometry"/></mxCell><mxCell id="a" value="Duplicate A" vertex="1" parent="1"><mxGeometry x="300" y="10" width="60" height="40" as="geometry"/></mxCell><mxCell id="b" value="B" vertex="1" parent="1"><mxGeometry x="260" y="10" width="60" height="40" as="geometry"/></mxCell><mxCell id="c" value="C" vertex="1" parent="1"><mxGeometry x="130" y="10" width="60" height="40" as="geometry"/></mxCell><mxCell id="orphan" value="非常に長い孤立ノードラベル" vertex="1" parent="1"><mxGeometry x="400" y="10" width="40" height="30" as="geometry"/></mxCell><mxCell id="edge1" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell><mxCell id="edge2" edge="1" parent="1" source="b" target="missing"><mxGeometry relative="1" as="geometry"/></mxCell><mxCell id="edge3" edge="1" parent="1" source="a" target="c"><mxGeometry relative="1" as="geometry"/></mxCell><mxCell id="edge-label" value="条件" edge="1" parent="1" source="a" target="b" style="fontSize=11;"><mxGeometry x="130" y="15" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>`, "utf8");

    const codes = (await scanDiagram(target)).anomalies.map((finding) => finding.code);
    assert.ok(codes.includes("DIAG-DRAWIO-001"));
    assert.ok(codes.includes("DIAG-DRAWIO-002"));
    assert.ok(codes.includes("DIAG-DRAWIO-003"));
    assert.ok(codes.includes("DIAG-DRAWIO-006"));
    assert.ok(codes.includes("DIAG-DRAWIO-007"));
    assert.ok(codes.includes("DIAG-DRAWIO-008"));
    assert.ok(codes.includes("DIAG-DRAWIO-009"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("DIAGRAM-X-RAY safely repairs draw.io geometry and leaves structural findings for review", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diagram-xray-drawio-repair-"));
  try {
    const target = path.join(directory, "broken.drawio");
    await writeFile(target, `<?xml version="1.0" encoding="UTF-8"?><mxfile><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="group" value="Group" style="swimlane;fontSize=12;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="180" height="120" as="geometry"/></mxCell><mxCell id="first" value="非常に長い日本語のノードラベル" style="rounded=1;fontSize=12;" vertex="1" parent="group"><mxGeometry x="20" y="50" width="60" height="30" as="geometry"/></mxCell><mxCell id="second" value="隣接ノード" style="rounded=1;fontSize=12;" vertex="1" parent="group"><mxGeometry x="75" y="50" width="100" height="40" as="geometry"/></mxCell><mxCell id="dangling" edge="1" parent="1" source="first" target="missing"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>`, "utf8");

    const before = await scanDiagram(target);
    assert.ok(before.anomalies.some((finding) => finding.code === "DIAG-DRAWIO-003"));
    assert.ok(before.anomalies.some((finding) => finding.code === "DIAG-DRAWIO-004"));
    assert.ok(before.anomalies.some((finding) => finding.code === "DIAG-DRAWIO-005"));
    assert.ok(before.anomalies.some((finding) => finding.code === "DIAG-DRAWIO-001"));

    const repair = await repairDiagram(target);
    assert.equal(repair.modified, true);
    assert.equal(repair.after.anomalies.some((finding) => finding.evidence.policy === "automatic"), false);
    assert.equal(repair.after.anomalies.some((finding) => finding.code === "DIAG-DRAWIO-001"), true);
    assert.equal((await repairDiagram(target)).modified, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

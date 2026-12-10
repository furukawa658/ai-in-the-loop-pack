import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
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

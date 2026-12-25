import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mermaidId } from "../src/diagram.js";
import { impactSheet } from "../src/impact.js";
import { mapSheet } from "../src/mapper.js";
import { traceSheet } from "../src/tracer.js";
import { createFixtureCsv, createImpactFixtureXlsx } from "./fixture.js";

async function withFixture(run: (targetPath: string, temporary: string) => Promise<void>): Promise<void> {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-impact-"));
  try {
    await run(await createImpactFixtureXlsx(path.join(temporary, "impact.xlsx")), temporary);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

test("reports downstream cells, recalculation scope, and print areas for a column edit", () => withFixture(async (targetPath) => {
  const before = createHash("sha256").update(await readFile(targetPath)).digest("hex");
  const impact = await impactSheet(targetPath, { sheet: "input", target: "$B:$B" });
  assert.equal(impact.targetHash, before);
  assert.deepEqual(impact.target, { sheet: "Input", range: "B:B", kind: "column" });
  assert.equal(impact.truncated, false);

  assert.deepEqual(
    impact.downstream.map((node) => `${node.key}@${node.depth}`),
    ["Input!C2@1", "Input!C3@1", "Input!C4@1", "集計!A2@1", "Input!C5@2", "集計!A1@3", "集計!A5@4", "Notes!A1@5"]
  );
  assert.equal(new Set(impact.downstream.map((node) => node.id)).size, impact.downstream.length);
  assert.ok(impact.downstream.every((node) => node.formula && !node.volatile));

  assert.deepEqual(impact.calculation.withoutCalculation, [
    { sheet: "Input", reason: "direct_edit", cellCount: 4, ranges: ["B1:B4"], omittedRangeCount: 0 }
  ]);
  const recalculation = new Map(impact.calculation.requiresExcelRecalculation.map((group) => [`${group.sheet}/${group.reason}`, group.ranges]));
  assert.deepEqual(recalculation.get("Input/formula_in_changed_range"), ["B5"]);
  assert.deepEqual(recalculation.get("Input/depends_on_changed_range"), ["C2:C5"]);
  assert.deepEqual(recalculation.get("集計/depends_on_changed_range"), ["A1:A2", "A5"]);
  assert.deepEqual(recalculation.get("集計/volatile_function"), ["A3"]);
  assert.deepEqual(recalculation.get("集計/dynamic_reference"), ["A4"]);
  assert.equal(impact.summary.recalculationRequiredCellCount, 11);

  assert.deepEqual(impact.printAreas, [
    { sheet: "Input", range: "A1:C5", containsTarget: true, affectedCellCount: 9, affectedRanges: ["B1:B5", "C2:C5"], omittedRangeCount: 0 },
    { sheet: "集計", range: "A1:A2", containsTarget: false, affectedCellCount: 2, affectedRanges: ["A1:A2"], omittedRangeCount: 0 }
  ]);
  assert.deepEqual(impact.sheetsWithoutPrintArea, ["Notes"]);
  assert.equal(impact.summary.affectedPrintAreaCount, 2);

  const lines = impact.diagram.source.split("\n");
  assert.equal(lines[0], "flowchart LR");
  assert.ok(lines.some((line) => /subgraph sheet_\d+\["集計"\]/.test(line)));
  const id = (nodeKey: string): string => mermaidId(
    [...impact.downstream, ...impact.changedCells].find((node) => node.key === nodeKey)!.id
  );
  assert.ok(lines.includes(`  ${id("Input!B2")} --> ${id("Input!C2")}`));
  assert.ok(lines.includes(`  ${id("Input!B:B")} --> ${id("集計!A2")}`));
  assert.ok(lines.includes(`  ${id("集計!A5")} --> ${id("Notes!A1")}`));
  assert.equal(createHash("sha256").update(await readFile(targetPath)).digest("hex"), before);
}));

test("reports named-range dependents for a single cell and bounds traversal", () => withFixture(async (targetPath, temporary) => {
  const cell = await impactSheet(targetPath, { sheet: "Input", target: "E1" });
  assert.equal(cell.target.kind, "cell");
  assert.deepEqual(cell.downstream.map((node) => node.key), ["集計!A5", "Notes!A1"]);
  assert.deepEqual(cell.printAreas.map((area) => [area.sheet, area.containsTarget, area.affectedCellCount]), [["Input", false, 0], ["集計", false, 0]]);

  const unused = await impactSheet(targetPath, { sheet: "Notes", target: "B1:B3" });
  assert.equal(unused.target.kind, "range");
  assert.equal(unused.summary.downstreamCellCount, 0);
  assert.equal(unused.calculation.requiresExcelRecalculation.some((group) => group.reason === "depends_on_changed_range"), false);

  const shallow = await impactSheet(targetPath, { sheet: "Input", target: "B2", maxDepth: 1 });
  assert.equal(shallow.truncated, true);
  assert.ok(shallow.downstream.every((node) => node.depth === 1));
  const capped = await impactSheet(targetPath, { sheet: "Input", target: "B2", maxNodes: 2 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.downstream.length, 2);

  const listed = await impactSheet(targetPath, { sheet: "Input", target: "B", maxListedCells: 1 });
  assert.equal(listed.downstream.length, 1);
  assert.equal(listed.omittedDownstreamCount, 7);
  assert.equal(listed.summary.downstreamCellCount, 8);
  assert.equal(listed.truncated, false);

  await assert.rejects(impactSheet(targetPath, { sheet: "Input", target: "B2:" }), /target cell/);
  await assert.rejects(impactSheet(targetPath, { sheet: "Missing", target: "B2" }), /missing or excluded/);

  const csvPath = await createFixtureCsv(path.join(temporary, "impact.csv"));
  const csv = await impactSheet(csvPath, { sheet: "CSV", target: "B" });
  assert.deepEqual(csv.downstream.map((node) => node.key), ["CSV!C2"]);
  assert.deepEqual(csv.printAreas, []);
}));

test("traces whole-column dependents, draws diagrams, and maps print areas", () => withFixture(async (targetPath) => {
  const trace = await traceSheet(targetPath, { sheet: "Input", address: "B9", direction: "dependents", includeDiagram: true });
  assert.deepEqual(trace.nodes.map((node) => node.key), ["Input!B9", "集計!A2"]);
  assert.equal(trace.nodes[0]?.exists, false);
  assert.ok(trace.nodes[0]?.cellId);
  assert.ok(trace.edges.some((edge) => edge.from === "集計!A2" && edge.to === "Input!B9"));
  assert.ok(trace.diagram?.source.includes(`${mermaidId(trace.nodes[0]!.cellId!)} --> ${mermaidId(trace.nodes[1]!.cellId!)}`));
  assert.equal((await traceSheet(targetPath, { sheet: "Input", address: "B2" })).diagram, undefined);

  const cycle = await traceSheet(targetPath, { sheet: "Notes", address: "C1", direction: "dependents" });
  assert.ok(cycle.cycles.some((path) => path.includes("Notes!C1") && path.includes("Notes!D1")));
  assert.equal(cycle.omittedUnresolvedReferenceCount, 0);

  const mapped = await mapSheet(targetPath);
  assert.deepEqual(mapped.sheets.map((sheet) => sheet.printAreas), [["A1:C5"], ["A1:A2"], []]);
  assert.ok(!mapped.namedRanges.some((name) => name.startsWith("_xlnm.")));
}));

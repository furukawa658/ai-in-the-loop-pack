import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { planRepairs } from "../src/planner.js";
import { scanSheet } from "../src/scanner.js";
import { traceSheet } from "../src/tracer.js";
import { createFixtureCsv, createFixtureXlsx } from "./fixture.js";

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function cellKey(sheet: string, address: string): string {
  return `${sheet}!${address}`;
}

test("traces precedents, dependents, cycles, and unresolved references", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-trace-"));
  try {
    const targetPath = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
    const precedents = await traceSheet(targetPath, {
      sheet: "Data",
      address: "E4",
      direction: "precedents",
      includeHidden: true,
      maxDepth: 10,
      maxNodes: 100
    });
    assert.equal(precedents.domain, "sheet-xray-trace");
    assert.ok(precedents.nodes.some((node) => cellKey(node.sheet, node.address) === "Data!A4"));
    assert.ok(precedents.nodes.some((node) => cellKey(node.sheet, node.address) === "Data!D4"));
    assert.ok(precedents.edges.some((edge) => edge.reference === "InputAlias" && edge.to === "Data!D4"));

    await assert.rejects(
      traceSheet(targetPath, { sheet: "Data", address: "A1", maxDepth: Number.NaN }),
      /maxDepth must be a finite number/
    );

    const unresolved = await traceSheet(targetPath, {
      sheet: "Data",
      address: "C1",
      direction: "precedents",
      includeHidden: true,
      maxDepth: 10,
      maxNodes: 100
    });
    assert.ok(unresolved.unresolvedReferences.some((reference) => reference.sheet === "Missing"));

    const dependents = await traceSheet(targetPath, {
      sheet: "Data",
      address: "D4",
      direction: "dependents",
      includeHidden: true,
      maxDepth: 10,
      maxNodes: 100
    });
    assert.ok(dependents.nodes.some((node) => cellKey(node.sheet, node.address) === "Data!C4"));
    assert.ok(dependents.nodes.some((node) => cellKey(node.sheet, node.address) === "Hidden!B1"));
    assert.ok(dependents.nodes.some((node) => cellKey(node.sheet, node.address) === "Data!E4"));

    const limited = await traceSheet(targetPath, {
      sheet: "Data",
      address: "D4",
      direction: "dependents",
      includeHidden: true,
      maxDepth: 10,
      maxNodes: 1
    });
    assert.equal(limited.truncated, true);
    assert.equal(limited.nodeCount, 1);

    const cycles = await traceSheet(targetPath, {
      sheet: "Data",
      address: "B1",
      direction: "both",
      includeHidden: true,
      maxDepth: 10,
      maxNodes: 100
    });
    assert.ok(cycles.cycles.some((cycle) => cycle.includes("Data!B1") && cycle.includes("Data!B2")));

    const csvPath = await createFixtureCsv(path.join(temporary, "fixture.csv"));
    const csvTrace = await traceSheet(csvPath, {
      sheet: "CSV",
      address: "C2",
      direction: "precedents",
      maxDepth: 5,
      maxNodes: 100
    });
    assert.ok(csvTrace.nodes.some((node) => node.key === "CSV!B2"));
    process.stdout.write("SHEET-X-RAY v0.4.0 trace checks passed\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("plans safe numeric and formula repairs without changing the workbook", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-plan-"));
  try {
    const targetPath = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
    const before = await readFile(targetPath);
    const report = await scanSheet(targetPath, { includeHidden: true });
    const result = await planRepairs(targetPath, report);
    assert.equal(result.domain, "sheet-xray-repair-plan");
    assert.equal(result.status, "proposed");
    assert.ok(result.plans.some((plan) => plan.operation === "convert_numeric_string"));
    assert.ok(result.plans.some((plan) => plan.operation === "fill_formula_pattern"));
    assert.ok(result.plans.every((plan) => plan.apply === false && plan.requiresApproval));
    assert.equal(hash(await readFile(targetPath)), hash(before));

    await appendFile(targetPath, "stale");
    const stale = await planRepairs(targetPath, report);
    assert.equal(stale.status, "rejected");
    assert.match(stale.reason, /stale/);
    process.stdout.write("SHEET-X-RAY v0.4.0 repair-plan checks passed\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

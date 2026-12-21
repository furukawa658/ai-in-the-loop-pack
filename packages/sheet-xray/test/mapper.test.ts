import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mapSheet, normalizeFormulaToR1C1 } from "../src/mapper.js";
import { createFixtureXlsx } from "./fixture.js";

test("normalizes relative formulas into compact R1C1 patterns", () => {
  assert.equal(normalizeFormulaToR1C1("D2*E2", 6, 2), "RC[-2]*RC[-1]");
  assert.equal(normalizeFormulaToR1C1("$D$2*E2", 6, 2), "R2C4*RC[-1]");
});

test("maps workbook structure without dumping all cell values", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-map-"));
  try {
    const targetPath = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
    const mapped = await mapSheet(targetPath, { includeHidden: true });
    assert.equal(mapped.sheets.length, 2);
    const data = mapped.sheets[0];
    assert.equal(data?.name, "Data");
    assert.equal(data?.usedRange, "A1:E6");
    assert.equal(data?.formulaCount, 6);
    assert.deepEqual(data?.mergedRanges, ["A3:B3"]);
    assert.ok(data?.formulaPatterns.length);
    assert.ok(data?.headers.every((header) => typeof header === "string"));
    const serialized = JSON.stringify(mapped);
    assert.ok(!serialized.includes("merged value"));
    assert.ok(!serialized.includes("\"shapes\""));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

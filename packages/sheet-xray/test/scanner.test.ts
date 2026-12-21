import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanSheet } from "../src/scanner.js";
import { createFixtureCsv, createFixtureXlsx } from "./fixture.js";

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("scans XLSX with stable sheet and cell identities without modifying it", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-"));
  try {
    const targetPath = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
    const before = await readFile(targetPath);
    const result = await scanSheet(targetPath, { includeHidden: true });
    const after = await readFile(targetPath);
    assert.equal(hash(after), hash(before));
    assert.equal(result.targetHash, hash(before));
    assert.equal(result.units.length, 2);
    assert.equal(result.units[0]?.name, "Data");
    assert.equal(result.units[1]?.hidden, true);
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));
    for (const code of ["FORMULA_ERROR", "INVALID_REFERENCE", "CIRCULAR_REFERENCE", "MERGED_CELL_COLLISION", "CELL_TEXT_CLIPPING_ESTIMATED", "NUMERIC_AS_STRING", "FORMULA_PATTERN_INCONSISTENCY"]) {
      assert.ok(codes.has(code), code);
    }
    const numericStrings = result.anomalies.filter((anomaly) => anomaly.code === "NUMERIC_AS_STRING");
    assert.equal(numericStrings.length, 1);
    assert.equal(numericStrings[0]?.evidence.address, "A4");
    const clipping = result.anomalies.find((anomaly) => anomaly.code === "CELL_TEXT_CLIPPING_ESTIMATED");
    assert.equal(clipping?.evidence.recommendedColumnWidth, 58.1);
    assert.equal(clipping?.remediation?.strategy, "widen_column_without_shrinking");
    const firstCell = result.units[0]?.shapes.find((shape) => shape.metrics?.address === "A1");
    assert.equal(firstCell?.id, "s1-cA1");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("scans CSV with formula errors and stable cell identities", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-"));
  try {
    const targetPath = await createFixtureCsv(path.join(temporary, "fixture.csv"));
    const before = await readFile(targetPath);
    const result = await scanSheet(targetPath);
    assert.equal(hash(await readFile(targetPath)), hash(before));
    assert.equal(result.units.length, 1);
    assert.equal(result.units[0]?.sourcePath, "fixture.csv");
    assert.ok(result.anomalies.some((anomaly) => anomaly.code === "FORMULA_ERROR"));
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "csv-cA1"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

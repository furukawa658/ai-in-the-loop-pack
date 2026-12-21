import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { patchSheet } from "../src/patcher.js";
import { scanSheet } from "../src/scanner.js";
import { createFixtureXlsx } from "./fixture.js";

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sheetData(xml: string): string {
  return /<sheetData>[\s\S]*?<\/sheetData>/.exec(xml)?.[0] ?? "";
}

test("previews and applies clipping widths without changing cell data or formulas", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-patch-"));
  try {
    const targetPath = await createFixtureXlsx(path.join(temporary, "fixture.xlsx"));
    const original = await readFile(targetPath);
    const report = await scanSheet(targetPath, { includeHidden: true });

    const preview = await patchSheet(targetPath, report, {
      autoFitColumns: true,
      fitPageWidth: true,
      freezeHeader: true,
      apply: false
    });
    assert.equal(preview.status, "preview");
    assert.equal(preview.changeCount, 3);
    assert.equal(hash(await readFile(targetPath)), hash(original));

    const outputPath = path.join(temporary, "patched.xlsx");
    const applied = await patchSheet(targetPath, report, {
      autoFitColumns: true,
      fitPageWidth: true,
      freezeHeader: true,
      apply: true,
      outputPath
    });
    assert.equal(applied.status, "applied");
    assert.equal(applied.changeCount, 3);

    const beforeEntries = unzipSync(original);
    const afterEntries = unzipSync(await readFile(outputPath));
    for (const [entryPath, beforeBytes] of Object.entries(beforeEntries)) {
      if (entryPath !== "xl/worksheets/sheet1.xml") {
        assert.deepEqual(afterEntries[entryPath], beforeBytes, entryPath);
      }
    }
    assert.equal(
      sheetData(strFromU8(afterEntries["xl/worksheets/sheet1.xml"]!)),
      sheetData(strFromU8(beforeEntries["xl/worksheets/sheet1.xml"]!))
    );
    const patchedXml = strFromU8(afterEntries["xl/worksheets/sheet1.xml"]!);
    assert.match(patchedXml, /<col min="1" max="1" width="58\.1" customWidth="1"\/>/);
    assert.match(patchedXml, /<sheetPr><pageSetUpPr fitToPage="1"\/><\/sheetPr>/);
    assert.match(patchedXml, /<pageSetup[^>]*fitToWidth="1"[^>]*fitToHeight="0"[^>]*\/>/);
    assert.match(patchedXml, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
    assert.notEqual(hash(zipSync(afterEntries)), hash(original));

    const verification = await scanSheet(outputPath, { includeHidden: true });
    const repeated = await patchSheet(outputPath, verification, {
      autoFitColumns: true,
      fitPageWidth: true,
      freezeHeader: true,
      apply: false
    });
    assert.equal(repeated.status, "unchanged");
    assert.equal(repeated.changeCount, 0);

    const inPlacePath = path.join(temporary, "in-place.xlsx");
    await writeFile(inPlacePath, original);
    const inPlaceReport = await scanSheet(inPlacePath, { includeHidden: true });
    const relativePath = path.relative(process.cwd(), inPlacePath);
    const inPlace = await patchSheet(inPlacePath, inPlaceReport, {
      autoFitColumns: true,
      apply: true,
      outputPath: relativePath
    });
    assert.equal(inPlace.status, "applied");
    assert.equal(inPlace.outputPath, path.resolve(inPlacePath));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

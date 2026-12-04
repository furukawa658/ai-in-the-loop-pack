import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { repairPdf, scanPdf } from "../src/scanner.js";

test("PDF-X-RAY detects and safely removes blank pages and leaked metadata", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "pdf-xray-"));
  try {
    const target = path.join(directory, "report.pdf");
    const pdf = await PDFDocument.create();
    pdf.setTitle("Untitled");
    pdf.setAuthor("C:\\Users\\generated-by-ai");
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([400, 600]).drawText("Report", { x: 40, y: 520, size: 20, font });
    pdf.addPage([400, 600]);
    await writeFile(target, await pdf.save());
    const before = await scanPdf(target);
    assert.ok(before.anomalies.some((item) => item.code === "PDF-003"));
    assert.ok(before.anomalies.some((item) => item.code === "PDF-006"));
    const repaired = await repairPdf(target);
    assert.equal(repaired.modified, true);
    assert.equal(repaired.after.summary.targetCount, 1);
    assert.equal(repaired.after.anomalies.some((item) => item.code === "PDF-003"), false);
    assert.equal(repaired.after.anomalies.some((item) => item.code === "PDF-006"), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

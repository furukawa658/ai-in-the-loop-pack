import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import {
  createRepairPreview,
  findDiagnosticAnomalies,
  previewRegion,
  renderPreviewHtml,
  renderRegionSvg
} from "../src/preview.js";
import { scanPptx, type SlidexScanResult } from "../src/scanner.js";
import { createBrandDeck, textShape, xfrm } from "./brand-fixture.js";
import { createFixturePptx } from "./fixture.js";

async function withScan(run: (scan: SlidexScanResult, deck: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "slidex-preview-"));
  try {
    const deck = await createFixturePptx(path.join(directory, "fixture.pptx"));
    await run(await scanPptx(deck, { includeHidden: true }), deck);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function sha256(filePath: string): Promise<string> {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}

for (const code of ["CHART_GRIDLINES_EXCESSIVE", "TABLE_ALIGNMENT_INCONSISTENT", "SHAPE_FILL_AND_LINE"]) {
  test(`compares a ${code} repair on a copy and keeps the original`, () => withScan(async (scan, deck) => {
    const anomaly = scan.anomalies.find((candidate) => candidate.code === code);
    assert.ok(anomaly);
    const { report, reportPath, beforeSvg, afterSvg } = await createRepairPreview(scan, anomaly.id);

    assert.equal(report.status, "applied");
    assert.equal(report.targetResolved, true);
    assert.deepEqual(report.unexpectedChanges, []);
    assert.deepEqual(report.nearby.regressed, []);
    assert.equal(report.verdict, "passed");
    assert.equal(report.slide, anomaly.unitIndex);
    assert.deepEqual(report.shapeIds, anomaly.targetIds);
    assert.equal(await sha256(deck), scan.targetHash);
    assert.equal(report.original.unchanged, true);
    assert.equal(await sha256(report.output!.path), report.output!.sha256);
    assert.notEqual(report.output!.sha256, report.original.sha256);
    assert.notEqual(beforeSvg, afterSvg);
    assert.equal(await readFile(report.images.after, "utf8"), afterSvg);
    assert.deepEqual(JSON.parse(await readFile(reportPath, "utf8")), report);
  }));
}

test("fails the check when a repair creates a new finding nearby", () => withScan(async (scan) => {
  const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION"
    && candidate.targetIds.includes("s2-sh4"))!;
  const { report } = await createRepairPreview(scan, anomaly.id);
  assert.equal(report.targetResolved, true);
  assert.ok(report.nearby.regressed.some((finding) => finding.code === "PSEUDO_TABLE_DETECTED"));
  assert.equal(report.verdict, "failed");
}));

async function previewEdgeShape(extraShapes: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "slidex-preview-edge-"));
  try {
    const deck = await createBrandDeck(path.join(directory, "edge.pptx"), {
      extraShapes: textShape(8, "Edge", xfrm(0.01, 0.8, 0.2, 0.08), `<a:rPr sz="1800"/>`, "Edge") + extraShapes
    });
    const scan = await scanPptx(deck);
    const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION"
      && candidate.targetIds.includes("s1-sh8"))!;
    const preview = await createRepairPreview(scan, anomaly.id);
    assert.equal(await sha256(deck), scan.targetHash);
    return preview;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("passes a safe-margin move that touches nothing else", async () => {
  const { report, beforeSvg, afterSvg } = await previewEdgeShape("");
  assert.equal(report.verdict, "passed");
  assert.equal(report.targetResolved, true);
  assert.deepEqual(report.shapeIds, ["s1-sh8"]);
  assert.notEqual(beforeSvg, afterSvg);
});

for (const [name, left] of [["onto a picture", 0.22], ["further over a picture", 0.19]] as const) {
  test(`fails the check when a repair moves the target ${name}`, async () => {
    const { report, afterSvg } = await previewEdgeShape(
      `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Side photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill/><p:spPr>${xfrm(left, 0.8, 0.1, 0.08)}</p:spPr></p:pic>`
    );
    assert.equal(report.targetResolved, true);
    assert.ok(report.nearby.regressed.some((finding) => finding.message.includes("Side photo")));
    assert.equal(report.verdict, "failed");
    assert.match(afterSvg, /\[image\] Side photo/);
  });
}

test("writes schema-ordered fonts and explicit outline and effect overrides", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "slidex-preview-xml-"));
  try {
    const styled = `<p:sp><p:nvSpPr><p:cNvPr id="8" name="Styled"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0.1, 0.8, 0.2, 0.08)}<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"/><a:effectLst><a:glow rad="100"/></a:effectLst></p:spPr></p:sp>`;
    const deck = await createBrandDeck(path.join(directory, "xml.pptx"), { extraShapes: styled });
    const scan = await scanPptx(deck);
    const repaired = async (code: string, shapeId: string) => {
      const anomaly = scan.anomalies.find((candidate) => candidate.code === code && candidate.targetIds.includes(shapeId))!;
      const { report } = await createRepairPreview(scan, anomaly.id);
      assert.equal(report.status, "applied", report.reason);
      return strFromU8(unzipSync(await readFile(report.output!.path))["ppt/slides/slide1.xml"]!);
    };
    assert.match(await repaired("FONT_INHERITED", "s1-sh4"), /<\/a:solidFill><a:latin typeface="Aptos"\/>/);
    assert.match(await repaired("SHAPE_FILL_AND_LINE", "s1-sh8"), /<\/a:solidFill><a:ln><a:noFill\/><\/a:ln><a:effectLst>/);
    assert.match(await repaired("SHAPE_GLOW_DETECTED", "s1-sh8"), /<a:ln w="9525"\/><a:effectLst\/><\/p:spPr>/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a preview when the deck changed after the scan", () => withScan(async (scan, deck) => {
  const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION")!;
  await writeFile(deck, Buffer.concat([await readFile(deck), Buffer.from([0])]));
  await assert.rejects(createRepairPreview(scan, anomaly.id), /SLIDEX_PREVIEW_STALE_SCAN/);
}));

test("maps Problems diagnostics only to deterministic repairs", () => withScan(async (scan) => {
  const repairable = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION")!;
  const rewrite = scan.anomalies.find((candidate) => candidate.code === "TEXT_BOX_OVERFLOW_ESTIMATED")!;
  const diagnostic = (code: string, message: string) => ({ source: "SLIDEX-RAY", message: `[${code}] ${message}` });
  assert.ok(findDiagnosticAnomalies(scan, diagnostic(repairable.code, repairable.message))
    .some((candidate) => candidate.id === repairable.id));
  assert.deepEqual(findDiagnosticAnomalies(scan, diagnostic(rewrite.code, rewrite.message)), []);
  assert.deepEqual(findDiagnosticAnomalies(scan, { message: repairable.message }), []);
}));

test("keeps preview regions valid for long edges, zero sizes, and off-slide shapes", () => {
  const full = previewRegion([{ x: 0, y: 0, w: 1, h: 0.01 }]);
  assert.deepEqual([full.x, full.w, full.y], [0, 1, 0]);
  assert.ok(full.h >= 0.2);

  const zero = previewRegion([{ x: 1, y: 1, w: 0, h: 0 }]);
  assert.ok(zero.w >= 0.2 && zero.h >= 0.2);
  assert.ok(zero.x + zero.w <= 1 + 1e-9 && zero.y + zero.h <= 1 + 1e-9);

  const offSlide = previewRegion([{ x: -0.2, y: 1.05, w: 0.1, h: 0.1 }]);
  assert.ok(offSlide.x <= -0.2 + 1e-9);
  assert.ok(offSlide.y + offSlide.h >= 1.15 - 1e-9);
});

test("escapes deck text in the schematic and preview page", () => {
  const svg = renderRegionSvg({
    index: 1,
    name: "Slide 1",
    hidden: false,
    sourcePath: "ppt/slides/slide1.xml",
    shapes: [{
      id: "s1-sh2",
      name: "Body",
      kind: "text",
      unitIndex: 1,
      box: { x: 0.1, y: 0.1, w: 0.5, h: 0.2 },
      text: "<script>\u0001",
      metrics: { fontSizePt: 18, fontNames: ["\"><script>"] as unknown as string }
    }]
  }, { x: 0, y: 0, w: 1, h: 1 }, ["s1-sh2"], { width: 12_192_000, height: 6_858_000 },
  { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 });
  assert.equal(svg.includes("<script"), false);
  assert.equal(svg.includes("\u0001"), false);
  assert.match(svg, /&lt;script&gt;/);

  const html = renderPreviewHtml({
    reportPath: "<img>",
    beforeSvg: svg,
    afterSvg: svg,
    report: {
      schemaVersion: "1.0.0",
      status: "applied",
      verdict: "passed",
      reason: "<b>",
      original: { path: "a", sha256: "0", unchanged: true },
      output: null,
      slide: 1,
      shapeIds: ["s1-sh2"],
      finding: { code: "X", severity: "warning", targetIds: [], message: "<img src=x>" },
      operations: [],
      targetResolved: true,
      nearby: { resolved: [], persisted: [], regressed: [] },
      unexpectedChanges: [],
      unverified: [],
      region: { x: 0, y: 0, w: 1, h: 1 },
      images: { kind: "geometry-schematic", before: "", after: "" }
    }
  });
  assert.equal(/<img|<b>|<script/.test(html), false);
  assert.match(html, /default-src 'none'/);
});

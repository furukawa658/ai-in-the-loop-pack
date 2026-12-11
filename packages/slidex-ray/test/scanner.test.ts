import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffScanResults } from "@ai-in-the-loop/xray-core";
import { applyQualityProfile, scanPptx } from "../src/scanner.js";
import { createFixturePptx } from "./fixture.js";

test("applies hidden-slide and safe-margin options through the native scanner", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-options-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const result = await scanPptx(targetPath, {
      includeHidden: false,
      safeMargin: { left: 0.2, right: 0.05, top: 0.06, bottom: 0.07 }
    });
    assert.equal(result.units.length, 2);
    assert.ok(result.units.every((unit) => !unit.hidden));
    assert.ok(result.anomalies.every((anomaly) => anomaly.unitIndex !== 3));
    assert.ok(result.anomalies.some((anomaly) => anomaly.code === "SAFE_MARGIN_VIOLATION" && anomaly.targetIds.includes("s2-sh2")));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("applies quality profiles while preserving the default scan contract", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-profile-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const presentation = await scanPptx(targetPath, { includeHidden: true });
    const partial = await scanPptx(targetPath, {
      includeHidden: true,
      profile: "partial"
    } as Parameters<typeof scanPptx>[1]);
    const presentationProfile = (presentation as unknown as { profile?: string }).profile;
    const partialProfile = (partial as unknown as { profile?: string }).profile;

    assert.equal(presentationProfile, "presentation");
    assert.equal(partialProfile, "partial");
    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "TEXT_BOX_TIGHT"));
    assert.equal(partial.anomalies.some((anomaly) => anomaly.code === "TEXT_BOX_TIGHT"), false);
    assert.equal(partial.anomalies.some((anomaly) =>
      anomaly.code === "SAFE_MARGIN_VIOLATION" && anomaly.severity === "warning"), false);
    assert.ok(partial.anomalies.some((anomaly) => anomaly.code === "TEXT_BOX_OVERFLOW_ESTIMATED"));
    assert.ok(partial.anomalies.every((anomaly) => anomaly.evidence?.profile === "partial"));

    const tight = {
      id: "profile-tight",
      code: "TEXT_BOX_TIGHT",
      severity: "warning" as const,
      unitIndex: 1,
      targetIds: ["shape-1"],
      message: "Tight",
      evidence: { estimatedLinesNeeded: 9, capacityLines: 10 }
    };
    assert.equal(applyQualityProfile([tight], "presentation").length, 1);
    assert.equal(applyQualityProfile([tight], "plan").length, 0);
    await assert.rejects(
      scanPptx(
        targetPath,
        { profile: "invalid" } as unknown as Parameters<typeof scanPptx>[1]
      ),
      /Unsupported SLIDEX-RAY profile/
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects cross-slide numbering and terminology drift", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-consistency-"));
  try {
    const targetPath = await createFixturePptx(
      path.join(temporary, "fixture.pptx"),
      { delivery: true, consistency: true }
    );
    const result = await scanPptx(targetPath, { profile: "plan", includeHidden: true });
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));

    assert.ok(codes.has("PAGE_NUMBER_INCONSISTENT"));
    assert.ok(codes.has("PAGE_REFERENCE_MISSING"));
    assert.ok(codes.has("CONTINUATION_RANGE_INVALID"));
    assert.ok(codes.has("LEGEND_NUMBER_REUSED"));
    assert.ok(codes.has("TERMINOLOGY_DRIFT"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects delivery-readiness defects in plan profile", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-delivery-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"), { delivery: true });
    const result = await scanPptx(targetPath, { profile: "plan", includeHidden: true });
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));

    assert.ok(codes.has("COVER_MISSING"));
    assert.ok(codes.has("TABLE_OF_CONTENTS_MISSING"));
    assert.ok(codes.has("INTERNAL_COMMENT_LEFT"));
    assert.equal(result.anomalies.some((anomaly) =>
      anomaly.code === "INTERNAL_COMMENT_LEFT" && anomaly.targetIds.some((id) =>
        result.units.flatMap((unit) => unit.shapes).find((shape) => shape.id === id)?.name === "Audience question")), false);
    assert.ok(codes.has("GENERIC_SHAPE_NAME"));
    assert.ok(codes.has("SPEAKER_NOTES_HISTORY"));
    assert.ok(codes.has("SPEAKER_NOTES_DUPLICATE_BODY"));
    assert.ok(codes.has("THANK_YOU_ONLY_FINAL_SLIDE"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects misleading chart types and chart styling", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-charts-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const result = await scanPptx(targetPath, { profile: "presentation" });
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));

    assert.ok(codes.has("CHART_3D_FORBIDDEN"));
    assert.ok(codes.has("CHART_DOUGHNUT_DISCOURAGED"));
    assert.ok(codes.has("CHART_AXIS_NOT_ZERO"));
    assert.ok(codes.has("CHART_DATA_LABELS_MISSING"));
    assert.ok(codes.has("CHART_VALUES_NOT_SORTED"));
    assert.ok(codes.has("CHART_GRIDLINES_EXCESSIVE"));
    assert.ok(codes.has("CHART_BORDER_NOISE"));
    assert.ok(codes.has("PIE_TOO_MANY_CATEGORIES"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects real-table and pseudo-table defects", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-tables-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const presentation = await scanPptx(targetPath, { profile: "presentation" });
    const partial = await scanPptx(targetPath, { profile: "partial" });
    const codes = new Set(presentation.anomalies.map((anomaly) => anomaly.code));

    assert.ok(codes.has("PSEUDO_TABLE_DETECTED"));
    assert.ok(codes.has("TABLE_GRID_TOO_DENSE"));
    assert.ok(codes.has("TABLE_CELL_PADDING_TOO_SMALL"));
    assert.ok(codes.has("TABLE_ALIGNMENT_INCONSISTENT"));
    assert.equal(partial.anomalies.some((anomaly) =>
      ["PSEUDO_TABLE_DETECTED", "TABLE_GRID_TOO_DENSE", "TABLE_CELL_PADDING_TOO_SMALL", "TABLE_ALIGNMENT_INCONSISTENT"].includes(anomaly.code)), false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects noisy shape and text effects", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-style-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const presentation = await scanPptx(targetPath, { profile: "presentation" });
    const partial = await scanPptx(targetPath, { profile: "partial" });
    const styleCodes = new Set(presentation.anomalies.map((anomaly) => anomaly.code));

    assert.ok(styleCodes.has("SHAPE_FILL_AND_LINE"));
    assert.ok(styleCodes.has("GRADIENT_FILL_DETECTED"));
    assert.ok(styleCodes.has("SHAPE_SHADOW_DETECTED"));
    assert.ok(styleCodes.has("SHAPE_GLOW_DETECTED"));
    assert.ok(styleCodes.has("SHAPE_BEVEL_DETECTED"));
    assert.ok(styleCodes.has("TEXT_EFFECT_DETECTED"));
    assert.equal(presentation.anomalies.some((anomaly) =>
      anomaly.code === "TEXT_EFFECT_DETECTED" && anomaly.targetIds.some((id) =>
        presentation.units.flatMap((unit) => unit.shapes).find((shape) => shape.id === id)?.name === "Empty effect card")), false);
    assert.equal(partial.anomalies.some((anomaly) =>
      ["SHAPE_FILL_AND_LINE", "GRADIENT_FILL_DETECTED", "SHAPE_SHADOW_DETECTED", "SHAPE_GLOW_DETECTED", "SHAPE_BEVEL_DETECTED", "TEXT_EFFECT_DETECTED"].includes(anomaly.code)), false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects alignment, spacing, and title clearance violations", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-geometry-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const presentation = await scanPptx(targetPath, { profile: "presentation" });
    const partial = await scanPptx(targetPath, { profile: "partial" });

    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "ELEMENT_MISALIGNED"));
    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "ADJACENT_GAP_TOO_SMALL"));
    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "TITLE_CLEARANCE_TOO_SMALL"));
    assert.equal(partial.anomalies.some((anomaly) =>
      ["ELEMENT_MISALIGNED", "ADJACENT_GAP_TOO_SMALL", "TITLE_CLEARANCE_TOO_SMALL"].includes(anomaly.code)), false);
    assert.ok(presentation.anomalies
      .filter((anomaly) => ["ELEMENT_MISALIGNED", "ADJACENT_GAP_TOO_SMALL", "TITLE_CLEARANCE_TOO_SMALL"].includes(anomaly.code))
      .every((anomaly) => anomaly.evidence?.profile === "presentation"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("detects font inheritance, serif typefaces, and profile minimum sizes", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-fonts-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const presentation = await scanPptx(targetPath, { profile: "presentation" });
    const plan = await scanPptx(targetPath, { profile: "plan" });

    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "FONT_INHERITED"));
    assert.ok(presentation.anomalies.some((anomaly) => anomaly.code === "FONT_SIZE_BELOW_MINIMUM"));
    assert.ok(presentation.anomalies.some((anomaly) =>
      anomaly.code === "SERIF_FONT_DETECTED" && anomaly.targetIds.some((id) =>
        presentation.units.flatMap((unit) => unit.shapes).find((shape) => shape.id === id)?.name === "SerifTitle")));
    const planShapes = plan.units.flatMap((unit) => unit.shapes);
    assert.equal(plan.anomalies.some((anomaly) =>
      anomaly.code === "FONT_SIZE_BELOW_MINIMUM" && anomaly.targetIds.some((id) =>
        planShapes.find((shape) => shape.id === id)?.metrics?.isTable !== true)), false);
    assert.equal(presentation.anomalies.some((anomaly) =>
      anomaly.code === "FONT_SIZE_BELOW_MINIMUM" && anomaly.targetIds.some((id) =>
        presentation.units.flatMap((unit) => unit.shapes).find((shape) => shape.id === id)?.name === "InheritedSize")), false);
    assert.equal(planShapes.find((shape) => shape.name === "EightPointTable")?.metrics?.isTable, true);
    assert.equal(plan.anomalies.some((anomaly) =>
      anomaly.code === "FONT_SIZE_BELOW_MINIMUM" && anomaly.targetIds.some((id) =>
        planShapes.find((shape) => shape.id === id)?.name === "EightPointTable")), false);
    assert.equal(plan.anomalies.some((anomaly) =>
      anomaly.code === "FONT_SIZE_BELOW_MINIMUM" && anomaly.targetIds.some((id) =>
        planShapes.find((shape) => shape.id === id)?.name === "SevenPointTable")), true);
    assert.ok(plan.anomalies.some((anomaly) => anomaly.code === "FONT_INHERITED"));
    assert.ok(presentation.anomalies
      .filter((anomaly) => anomaly.code.startsWith("FONT_") || anomaly.code === "SERIF_FONT_DETECTED")
      .every((anomaly) => anomaly.evidence?.profile === "presentation"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("suppresses known false positives for template and connector elements", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-precision-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const result = await scanPptx(targetPath, { includeHidden: true });
    const anomaliesFor = (shapeName: string) => result.anomalies.filter((anomaly) =>
      anomaly.targetIds.some((targetId) => result.units
        .flatMap((unit) => unit.shapes)
        .find((shape) => shape.id === targetId)?.name === shapeName));

    assert.equal(anomaliesFor("AccentBar").length, 0);
    assert.equal(anomaliesFor("Accessibility title").length, 0);
    assert.equal(anomaliesFor("Connector 6").some((anomaly) =>
      ["SHAPE_OVERLAP", "ELEMENT_MISALIGNED", "ADJACENT_GAP_TOO_SMALL"].includes(anomaly.code)), false);
    assert.equal(anomaliesFor("ContainedLabel").some((anomaly) => anomaly.code === "SHAPE_OVERLAP"), false);
    assert.equal(anomaliesFor("On-slide title").some((anomaly) => anomaly.code === "TEXT_BOX_OVERFLOW_ESTIMATED"), true);
    assert.equal(anomaliesFor("TopTextBand").some((anomaly) => anomaly.code === "SAFE_MARGIN_VIOLATION"), true);
    assert.equal(result.anomalies.some((anomaly) =>
      anomaly.code === "TEXT_BOX_TIGHT" && anomaly.targetIds.some((targetId) =>
        result.units.flatMap((unit) => unit.shapes).find((shape) => shape.id === targetId)?.text === "")), false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("scans PPTX in display order without modifying the file", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const before = await readFile(targetPath);
    const beforeHash = createHash("sha256").update(before).digest("hex");

    const result = await scanPptx(targetPath, { includeHidden: true });
    const after = await readFile(targetPath);
    const afterHash = createHash("sha256").update(after).digest("hex");

    assert.equal(afterHash, beforeHash);
    assert.equal(result.targetHash, beforeHash);
    assert.equal(result.units.length, 3);
    assert.equal(result.units[0]?.sourcePath, "ppt/slides/slide2.xml");
    assert.equal(result.units[1]?.sourcePath, "ppt/slides/slide1.xml");
    assert.equal(result.units[2]?.hidden, true);

    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));
    assert.ok(codes.has("TEXT_BOX_OVERFLOW_ESTIMATED"));
    assert.ok(codes.has("SHAPE_OVERLAP"));
    assert.ok(codes.has("SAFE_MARGIN_VIOLATION"));
    assert.ok(codes.has("GROUP_CHILD_OVERFLOW"));

    const selfDiff = diffScanResults(result, result);
    assert.equal(selfDiff.regressed.length, 0);
    assert.equal(selfDiff.resolved.length, 0);
    assert.equal(selfDiff.rollbackRecommended, false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

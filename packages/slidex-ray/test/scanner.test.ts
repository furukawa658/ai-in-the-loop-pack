import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffScanResults } from "@ai-in-the-loop/xray-core";
import { scanPptx } from "../src/scanner.js";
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
    assert.equal(anomaliesFor("Connector 6").some((anomaly) => anomaly.code === "SHAPE_OVERLAP"), false);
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

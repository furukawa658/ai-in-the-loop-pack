import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import {
  calculateTextBudget,
  computeTextHash,
  deltaE76,
  measureWeightedChars,
  placeholderAnomalies
} from "../src/brand.js";
import type { SlidexConfig } from "../src/config.js";
import { assertCompatibleScans, scanPptx } from "../src/scanner.js";
import { runInitCommand } from "../src/init.js";
import {
  applySlidePatchSet,
  createRepairPatchSet,
  rollbackSlidePatch,
  validateSlidePatchSet,
  type SlidePatchApplyOptions
} from "../src/patch.js";
import { createFixturePptx } from "./fixture.js";

const configJson: SlidexConfig = {
  version: 1,
  defaultProfile: "presentation",
  typography: {
    allowedFontFamilies: ["Segoe UI", "Yu Gothic UI"],
    minBodyFontSizePt: 12,
    minTitleFontSizePt: 22
  },
  palette: {
    allowedHex: ["#2563EB", "#F8FAFC"],
    toleranceDeltaE: 3,
    checkShapes: true,
    checkText: true
  },
  delivery: {
    enableDefaultPlaceholders: true,
    forbiddenPatterns: ["社外秘_DRAFT"],
    disallowHiddenSlides: true
  }
};

async function writeConfig(directory: string, value: unknown = configJson): Promise<string> {
  const configPath = path.join(directory, "slidex.config.json");
  await writeFile(configPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return configPath;
}

test("loads brand config from a parent directory and records a stable hash", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-v07-config-"));
  try {
    await writeConfig(temporary);
    const deck = await createFixturePptx(path.join(temporary, "nested", "fixture.pptx"));
    const first = await scanPptx(deck, { includeHidden: true });
    const second = await scanPptx(deck, { includeHidden: true });

    assert.equal(first.profile, "presentation");
    assert.equal(first.configPath, path.join(temporary, "slidex.config.json"));
    assert.match(first.configHash, /^sha256:[0-9a-f]{16}$/);
    assert.equal(first.configHash, second.configHash);
    assert.ok(first.anomalies.some((anomaly) => anomaly.code === "FONT_FAMILY_NOT_ALLOWED"));
    assert.ok(first.anomalies.some((anomaly) => anomaly.code === "COLOR_NOT_ALLOWED"));
    assert.ok(first.anomalies.some((anomaly) => anomaly.code === "HIDDEN_SLIDE_FORBIDDEN"));

    await writeConfig(temporary, { ...configJson, typography: { ...configJson.typography, minBodyFontSizePt: 13 } });
    const changed = await scanPptx(deck, { includeHidden: true });
    assert.notEqual(first.configHash, changed.configHash);
    assert.throws(() => assertCompatibleScans(first, changed), /different configHash/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("calculates CJK-aware text budgets and detects unresolved placeholders", () => {
  const measured = measureWeightedChars("導入効果2026");
  assert.deepEqual(measured, { rawLength: 8, weightedLength: 6.2, cjkRatio: 0.5 });

  const shape = {
    id: "s1-sh1",
    name: "Body",
    kind: "text" as const,
    unitIndex: 1,
    box: { x: 0.1, y: 0.1, w: 0.12, h: 0.05 },
    text: "本プロジェクトでは既存基盤を更新し、クラウド移行と自動テストの整備を進めます。",
    metrics: { fontSizePt: 12, minFontSizePt: 12 }
  };
  const budget = calculateTextBudget(shape, { width: 12_192_000, height: 6_858_000 }, 12);
  assert.ok(budget);
  assert.equal(budget!.unit, "weighted-chars");
  assert.ok(budget!.targetMaxChars < budget!.currentChars);
  assert.ok(budget!.reductionNeeded > 0);
  assert.ok(budget!.cjkRatio > 0.9);

  const findings = placeholderAnomalies([{
    index: 2,
    name: "Draft",
    hidden: false,
    sourcePath: "ppt/slides/slide2.xml",
    shapes: [
      { ...shape, text: "Release date: [TBD]" },
      { ...shape, id: "s2-sh2", text: "担当者: {{owner}}" },
      { ...shape, id: "s2-sh3", text: "本資料は社外秘_DRAFT版です" }
    ]
  }], "presentation", configJson);
  assert.equal(findings.length, 3);
  assert.ok(findings.every((finding) => finding.severity === "error"));
  assert.ok(findings.every((finding) => finding.evidence.repairability === "agent-rewrite-required"));

  const planFinding = placeholderAnomalies([{
    index: 1,
    name: "Draft",
    hidden: false,
    sourcePath: "ppt/slides/slide1.xml",
    shapes: [{ ...shape, text: "TODO: 後で追記" }]
  }], "plan", null);
  assert.equal(planFinding[0]?.severity, "warning");
  assert.ok(deltaE76("#2563EB", "#2664EC") < 3);
  assert.ok(deltaE76("#2563EB", "#FF0000") > 3);
});

test("adds text budgets and text hashes to overflow reports", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-v07-budget-"));
  try {
    const deck = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const scan = await scanPptx(deck);
    const finding = scan.anomalies.find((candidate) => candidate.code === "TEXT_BOX_OVERFLOW_ESTIMATED");
    assert.ok(finding);
    assert.ok(finding!.evidence.textBudget);
    assert.equal(finding!.evidence.repairability, "agent-rewrite-required");

    const shape = scan.units.flatMap((unit) => unit.shapes).find((candidate) => candidate.id === finding!.targetIds[0]);
    assert.ok(shape?.text);
    assert.equal(computeTextHash(shape!.text!), computeTextHash(shape!.text!.replace(/\r\n/g, "\n")));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("applies replace_text with stale-hash protection and preserves run style", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-v07-text-patch-"));
  try {
    const deck = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const base = await scanPptx(deck);
    const anomaly = base.anomalies.find((candidate) => candidate.code === "TEXT_BOX_OVERFLOW_ESTIMATED")!;
    const shape = base.units.find((unit) => unit.index === anomaly.unitIndex)!.shapes.find((candidate) => candidate.id === anomaly.targetIds[0])!;
    const patchSet = {
      schemaVersion: "1.0.0" as const,
      targetPath: deck,
      targetHash: base.targetHash,
      patches: [{
        id: "replace-overflow",
        signature: `replace_text:${base.targetHash}:${anomaly.unitIndex}:${shape.id}`,
        anomalyId: anomaly.id,
        op: "replace_text",
        unitIndex: anomaly.unitIndex,
        targetId: shape.id,
        arguments: {
          expectedTextHash: computeTextHash(shape.text ?? ""),
          newText: "Concise status",
          preserveRunStyle: true
        },
        rationale: "Shorten overflowing text within the measured budget."
      }]
    };
    assert.equal(validateSlidePatchSet(base, patchSet).valid, true);
    const options: SlidePatchApplyOptions = {
      snapshotPath: path.join(temporary, "snapshot.pptx"),
      includeHidden: true
    };
    const result = await applySlidePatchSet(base, patchSet, options);
    assert.equal(result.status, "applied");
    assert.equal(result.verificationScan?.anomalies.some((candidate) => candidate.id === anomaly.id), false);

    const files = unzipSync(await readFile(deck)) as Record<string, Uint8Array>;
    const xml = strFromU8(files["ppt/slides/slide2.xml"]!);
    assert.match(xml, /<a:t>Concise status<\/a:t>/);
    assert.match(xml, /<a:rPr[^>]*sz="1800"/);

    const stale = {
      ...patchSet,
      targetHash: result.targetHash,
      patches: [{ ...patchSet.patches[0]!, signature: "stale" }]
    };
    const staleBase = {
      ...result.verificationScan!,
      anomalies: [...result.verificationScan!.anomalies, anomaly]
    };
    const staleValidation = validateSlidePatchSet(staleBase, stale);
    assert.equal(staleValidation.valid, true);
    const staleResult = await applySlidePatchSet(staleBase, stale, {
      snapshotPath: path.join(temporary, "snapshot-stale.pptx")
    });
    assert.notEqual(staleResult.status, "applied");
    assert.match(staleResult.reason, /STALE_TEXT_HASH|failed/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("plans and applies brand font replacements for the configured script slot", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-v07-font-patch-"));
  try {
    await writeConfig(temporary);
    const deck = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const base = await scanPptx(deck);
    const finding = base.anomalies.find((candidate) => candidate.code === "FONT_FAMILY_NOT_ALLOWED")!;
    const cjkFinding = {
      ...finding,
      id: `${finding.id}-cjk`,
      evidence: {
        ...finding.evidence,
        actualFontFamily: "ＭＳ Ｐゴシック",
        suggestedFontFamily: "Yu Gothic UI"
      }
    };
    const scanWithCjk = { ...base, anomalies: [...base.anomalies, cjkFinding] };
    const latinPatch = createRepairPatchSet(scanWithCjk, finding.id);
    const cjkPatch = createRepairPatchSet(scanWithCjk, cjkFinding.id);
    assert.notEqual(latinPatch.patches[0]?.signature, cjkPatch.patches[0]?.signature);
    const patchSet = createRepairPatchSet(base, finding.id);
    assert.equal(patchSet.patches[0]?.op, "replace_font_family");
    assert.equal(patchSet.patches[0]?.arguments.scriptSlot, "latin");
    const result = await applySlidePatchSet(base, patchSet, {
      snapshotPath: path.join(temporary, "font-snapshot.pptx"),
      includeHidden: true
    });
    assert.equal(result.status, "applied");
    assert.equal(result.verificationScan?.configHash, base.configHash);
    const rollback = await rollbackSlidePatch(result, { includeHidden: true });
    assert.equal(rollback.status, "rolled_back");
    assert.equal(rollback.verificationScan?.configHash, base.configHash);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("initializes config from presets and approved PPTX decks", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-v07-init-"));
  try {
    const output = path.join(temporary, "slidex.config.json");
    const preset = await runInitCommand({ preset: "jp-biz", outPath: output });
    assert.equal(preset.source, "preset:jp-biz");
    assert.equal(preset.config.typography?.minBodyFontSizePt, 12);
    await assert.rejects(runInitCommand({ preset: "default", outPath: output }), /SLIDEX_INIT_EXISTS/);

    const deck = await createFixturePptx(path.join(temporary, "brand-master.pptx"));
    const extracted = await runInitCommand({
      fromPptx: deck,
      outPath: path.join(temporary, "extracted.json"),
      force: true
    });
    assert.equal(extracted.source, "extracted:brand-master.pptx");
    assert.equal(extracted.report?.needsReview, true);
    assert.ok(extracted.report?.candidates.some((entry) => entry.field === "typography.allowedFontFamilies"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

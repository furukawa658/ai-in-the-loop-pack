import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { XrayPatch, XrayPatchSet } from "@ai-in-the-loop/xray-core";
import { validateSlidePatchSet } from "../src/patch.js";
import { scanPptx } from "../src/scanner.js";
import { createFixturePptx } from "./fixture.js";

function patchFor(
  targetPath: string,
  targetHash: string,
  patch: Partial<XrayPatch> & Pick<XrayPatch, "anomalyId" | "op" | "unitIndex" | "targetId" | "arguments">
): XrayPatchSet {
  return {
    schemaVersion: "1.0.0",
    targetPath,
    targetHash,
    patches: [{
      id: "patch-1",
      signature: `${patch.op}:${patch.unitIndex}:${patch.targetId}`,
      rationale: "Test geometry correction.",
      ...patch
    }]
  };
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("validates supported slide geometry patch contracts", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-patch-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const scan = await scanPptx(targetPath, { includeHidden: true });
    const unit = scan.units.find((candidate) => candidate.shapes.some((shape) => shape.name === "MarginWarning"));
    const target = unit?.shapes.find((shape) => shape.name === "MarginWarning");
    const anomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION" && candidate.targetIds.includes(target?.id ?? ""));
    assert.ok(unit);
    assert.ok(target);
    assert.ok(anomaly);

    for (const [op, argumentsValue] of [
      ["move_shape", { x: 0.05, y: 0.80 }],
      ["resize_shape", { w: 0.20, h: 0.10 }]
    ] as const) {
      const result = validateSlidePatchSet(scan, patchFor(targetPath, scan.targetHash, {
        anomalyId: anomaly.id,
        op,
        unitIndex: unit.index,
        targetId: target.id,
        arguments: argumentsValue
      }));
      assert.equal(result.valid, true, JSON.stringify(result.issues));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects unsafe patch contracts without changing the PPTX", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-patch-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const scan = await scanPptx(targetPath, { includeHidden: true });
    const sourceUnit = scan.units.find((candidate) => candidate.shapes.some((shape) => shape.name === "MarginWarning"));
    const sourceShape = sourceUnit?.shapes.find((shape) => shape.name === "MarginWarning");
    const sourceAnomaly = scan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION" && candidate.targetIds.includes(sourceShape?.id ?? ""));
    const groupShape = scan.units.flatMap((unit) => unit.shapes).find((shape) => (shape.groupPath?.length ?? 0) > 0);
    const groupUnit = scan.units.find((unit) => unit.shapes.some((shape) => shape.id === groupShape?.id));
    const groupAnomaly = scan.anomalies.find((candidate) => candidate.code === "GROUP_CHILD_OVERFLOW" && candidate.targetIds.includes(groupShape?.id ?? ""));
    assert.ok(sourceUnit);
    assert.ok(sourceShape);
    assert.ok(sourceAnomaly);
    assert.ok(groupShape);
    assert.ok(groupUnit);
    assert.ok(groupAnomaly);

    const before = await readFile(targetPath);
    const invalidSets: Array<{ code: string; set: XrayPatchSet }> = [
      {
        code: "STALE_TARGET_HASH",
        set: patchFor(targetPath, "0".repeat(64), {
          anomalyId: sourceAnomaly.id,
          op: "move_shape",
          unitIndex: sourceUnit.index,
          targetId: sourceShape.id,
          arguments: { x: 0.05, y: 0.80 }
        })
      },
      {
        code: "UNSUPPORTED_OPERATION",
        set: patchFor(targetPath, scan.targetHash, {
          anomalyId: sourceAnomaly.id,
          op: "replace_text",
          unitIndex: sourceUnit.index,
          targetId: sourceShape.id,
          arguments: { text: "Changed" }
        })
      },
      {
        code: "TARGET_NOT_FOUND",
        set: patchFor(targetPath, scan.targetHash, {
          anomalyId: sourceAnomaly.id,
          op: "move_shape",
          unitIndex: sourceUnit.index === 1 ? 2 : 1,
          targetId: sourceShape.id,
          arguments: { x: 0.05, y: 0.80 }
        })
      },
      {
        code: "GROUP_TARGET_UNSUPPORTED",
        set: patchFor(targetPath, scan.targetHash, {
          anomalyId: groupAnomaly.id,
          op: "move_shape",
          unitIndex: groupUnit.index,
          targetId: groupShape.id,
          arguments: { x: 0.70, y: 0.20 }
        })
      },
      {
        code: "INVALID_ARGUMENTS",
        set: patchFor(targetPath, scan.targetHash, {
          anomalyId: sourceAnomaly.id,
          op: "move_shape",
          unitIndex: sourceUnit.index,
          targetId: sourceShape.id,
          arguments: { x: "left" }
        })
      },
      {
        code: "PATCH_OUT_OF_BOUNDS",
        set: patchFor(targetPath, scan.targetHash, {
          anomalyId: sourceAnomaly.id,
          op: "move_shape",
          unitIndex: sourceUnit.index,
          targetId: sourceShape.id,
          arguments: { x: 0.90, y: 0.90 }
        })
      }
    ];

    for (const { code, set } of invalidSets) {
      const validation = validateSlidePatchSet(scan, set);
      assert.equal(validation.valid, false, code);
      assert.ok(validation.issues.some((issue) => issue.code === code), `${code}: ${JSON.stringify(validation.issues)}`);
      const after = await readFile(targetPath);
      assert.equal(hash(after), hash(before), `${code} changed the source PPTX`);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

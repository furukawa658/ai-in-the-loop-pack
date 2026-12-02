import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import type { XrayPatch, XrayPatchSet } from "@ai-in-the-loop/xray-core";
import { applySlidePatchSet, validateSlidePatchSet } from "../src/patch.js";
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

function shapeXml(files: Record<string, Uint8Array>, entryPath: string, shapeId: string): string | undefined {
  const xml = strFromU8(files[entryPath] ?? new Uint8Array());
  return [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)]
    .map((match) => match[0])
    .find((candidate) => new RegExp(`<p:cNvPr\\b[^>]*\\bid="${shapeId}"`).test(candidate));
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

test("applies one geometry patch and preserves unrelated PPTX entries", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-patch-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const before = await readFile(targetPath);
    const baseScan = await scanPptx(targetPath, { includeHidden: true });
    const anomaly = baseScan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION");
    assert.ok(anomaly);
    const targetId = anomaly.targetIds[0];
    assert.ok(targetId);
    const unit = baseScan.units.find((candidate) => candidate.index === anomaly.unitIndex);
    assert.ok(unit);
    const patchSet = patchFor(targetPath, baseScan.targetHash, {
      anomalyId: anomaly.id,
      op: "move_shape",
      unitIndex: anomaly.unitIndex,
      targetId,
      arguments: { x: 0.05, y: 0.79 }
    });

    const result = await applySlidePatchSet(baseScan, patchSet, { includeHidden: true });
    const after = await readFile(targetPath);
    const beforeFiles = unzipSync(before) as Record<string, Uint8Array>;
    const afterFiles = unzipSync(after) as Record<string, Uint8Array>;
    const changedEntry = unit.sourcePath;
    for (const [entryPath, entryBytes] of Object.entries(beforeFiles)) {
      if (entryPath !== changedEntry) {
        assert.deepEqual(afterFiles[entryPath], entryBytes, `${entryPath} changed unexpectedly`);
      }
    }
    for (const shape of unit.shapes) {
      if (shape.id !== targetId) {
        const rawId: string | undefined = shape.id.match(/-sh(.+)$/)?.[1];
        assert.ok(rawId);
        assert.equal(
          shapeXml(afterFiles, changedEntry, rawId),
          shapeXml(beforeFiles, changedEntry, rawId),
          `${shape.id} changed unexpectedly`
        );
      }
    }
    assert.equal(result.status, "applied");
    assert.equal(result.validation.valid, true);
    assert.equal(result.diff?.resolved.some((candidate) => candidate.id === anomaly.id), true);
    assert.equal(result.snapshot.hash, hash(before));
    assert.notEqual(hash(after), hash(before));
    assert.equal(result.targetHash, hash(after));
    assert.equal(result.verificationScan?.targetHash, hash(after));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rolls back an applied patch when the rescan introduces an error", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-patch-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const before = await readFile(targetPath);
    const baseScan = await scanPptx(targetPath, { includeHidden: true });
    const anomaly = baseScan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION");
    assert.ok(anomaly);
    const targetId = anomaly.targetIds[0];
    assert.ok(targetId);
    const patchSet = patchFor(targetPath, baseScan.targetHash, {
      anomalyId: anomaly.id,
      op: "resize_shape",
      unitIndex: anomaly.unitIndex,
      targetId,
      arguments: { w: 0.05, h: 0.05 }
    });

    const result = await applySlidePatchSet(baseScan, patchSet, { includeHidden: true });
    const after = await readFile(targetPath);
    assert.equal(result.status, "rolled_back");
    assert.equal(result.diff?.rollbackRecommended, true);
    assert.equal(hash(after), hash(before));
    assert.equal(result.verificationScan?.targetHash, hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects a patch when the current file differs from the scan hash", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-ray-patch-"));
  try {
    const targetPath = await createFixturePptx(path.join(temporary, "fixture.pptx"));
    const baseScan = await scanPptx(targetPath, { includeHidden: true });
    const anomaly = baseScan.anomalies.find((candidate) => candidate.code === "SAFE_MARGIN_VIOLATION");
    assert.ok(anomaly);
    const targetId = anomaly.targetIds[0];
    assert.ok(targetId);
    const original = await readFile(targetPath);
    const changed = Buffer.concat([original, Buffer.from("changed-after-scan")]);
    await writeFile(targetPath, changed);
    const patchSet = patchFor(targetPath, baseScan.targetHash, {
      anomalyId: anomaly.id,
      op: "move_shape",
      unitIndex: anomaly.unitIndex,
      targetId,
      arguments: { x: 0.05, y: 0.79 }
    });

    const result = await applySlidePatchSet(baseScan, patchSet, { includeHidden: true });
    assert.equal(result.status, "rejected");
    assert.ok(result.validation.issues.some((candidate) => candidate.code === "STALE_CURRENT_FILE"));
    assert.deepEqual(await readFile(targetPath), changed);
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

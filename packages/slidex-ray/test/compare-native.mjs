import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanPptx } from "../dist-ts/src/scanner.js";
import { createFixturePptx } from "../dist-ts/test/fixture.js";
import { SlidexNative } from "./native-client.mjs";

function normalizeShape(shape) {
  return {
    id: shape.id,
    name: shape.name,
    kind: shape.kind,
    unitIndex: shape.unitIndex,
    groupPath: shape.groupPath ?? [],
    box: shape.box,
    text: shape.text ?? "",
    metrics: shape.metrics ?? {}
  };
}

function normalize(value) {
  return {
    units: value.units.map((unit) => ({
      index: unit.index,
      name: unit.name,
      hidden: unit.hidden,
      sourcePath: unit.sourcePath,
      shapes: unit.shapes.map(normalizeShape)
    })),
    anomalies: value.anomalies.map((anomaly) => ({
      id: anomaly.id,
      code: anomaly.code,
      severity: anomaly.severity,
      unitIndex: anomaly.unitIndex,
      targetIds: anomaly.targetIds,
      message: anomaly.message,
      evidence: anomaly.evidence,
      region: anomaly.region
    }))
  };
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-native-compare-"));
try {
  const target = await createFixturePptx(path.join(temporary, "fixture.pptx"));
  const expected = normalize(await scanPptx(target, { includeHidden: true }));
  const native = await SlidexNative.load();
  const actual = normalize(native.scanPptx(await readFile(target)));
  assert.deepEqual(actual, expected);
  process.stdout.write(`${JSON.stringify({ status: "passed", units: actual.units.length, anomalies: actual.anomalies.length })}\n`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}

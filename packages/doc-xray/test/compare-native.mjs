import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanDocx } from "../dist-ts/src/scanner.js";
import { createFixtureDocx } from "../dist-ts/test/fixture.js";
import { DocxNative } from "./native-client.mjs";

function normalize(value) {
  return {
    units: value.units.map((unit) => ({
      index: unit.index,
      hidden: unit.hidden,
      sourcePath: unit.sourcePath,
      shapes: unit.shapes.map((shape) => ({ id: shape.id, name: shape.name, kind: shape.kind, unitIndex: shape.unitIndex, text: shape.text ?? null, metrics: shape.metrics ?? {} }))
    })),
    anomalies: value.anomalies.map((anomaly) => ({ code: anomaly.code, severity: anomaly.severity, unitIndex: anomaly.unitIndex, targetIds: anomaly.targetIds, message: anomaly.message, evidence: anomaly.evidence })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  };
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "docx-native-compare-"));
try {
  const target = await createFixtureDocx(path.join(temporary, "fixture.docx"));
  const expected = normalize(await scanDocx(target));
  const native = await DocxNative.load();
  const actual = normalize(native.scanDocx(await readFile(target)));
  assert.deepEqual(actual, expected);
  process.stdout.write(`${JSON.stringify({ status: "passed", shapes: actual.units[0]?.shapes.length, anomalies: actual.anomalies.length })}\n`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}

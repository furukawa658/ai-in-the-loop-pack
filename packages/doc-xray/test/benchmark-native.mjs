import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { strToU8, zipSync } from "fflate";
import { scanDocx } from "../dist-ts/src/scanner.js";
import { createFixtureDocx } from "../dist-ts/test/fixture.js";
import { DocxNative } from "./native-client.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(scriptPath), "..");
const argumentsList = process.argv.slice(2);
const runnerIndex = argumentsList.indexOf("--runner");

function percentile(sorted, ratio) { return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)]; }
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
async function createGeneratedDocx(filePath, paragraphCount) {
  const paragraphs = [];
  for (let index = 1; index <= paragraphCount; index += 1) {
    paragraphs.push(`<w:p><w:r><w:t>Generated paragraph ${index} with deterministic document text.</w:t></w:r></w:p>`);
  }
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join("")}<w:sectPr><w:pgNumType w:start="1"/></w:sectPr></w:body></w:document>`),
    "word/numbering.xml": strToU8(`<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`)
  };
  await writeFile(filePath, zipSync(files, { level: 6 }));
  return filePath;
}
async function runBenchmark(runner, filePath, runs) {
  const bytes = await readFile(filePath);
  const native = runner === "rust-wasm" ? await DocxNative.load() : undefined;
  const execute = runner === "typescript" ? () => scanDocx(filePath) : () => native.scanDocx(bytes);
  for (let index = 0; index < 3; index += 1) await execute();
  const durations = [];
  let result;
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    result = await execute();
    durations.push(performance.now() - started);
  }
  durations.sort((left, right) => left - right);
  return { runner, runs, medianMs: durations[Math.floor(durations.length / 2)], p95Ms: percentile(durations, 0.95), meanMs: durations.reduce((sum, value) => sum + value, 0) / durations.length, maxRssKb: process.resourceUsage().maxRSS, signature: normalize(result) };
}
async function runnerMain() {
  const runner = argumentsList[runnerIndex + 1];
  const filePath = path.resolve(argumentsList[argumentsList.indexOf("--file") + 1]);
  const runs = Number(argumentsList[argumentsList.indexOf("--runs") + 1] ?? 30);
  process.stdout.write(`${JSON.stringify(await runBenchmark(runner, filePath, runs))}\n`);
}
function runChild(runner, filePath, runs) {
  const child = spawnSync(process.execPath, [scriptPath, "--runner", runner, "--file", filePath, "--runs", String(runs)], { cwd: packageRoot, encoding: "utf8", env: process.env, maxBuffer: 128 * 1024 * 1024 });
  if (child.status !== 0) throw new Error(child.stderr || child.stdout || `${runner} benchmark failed`);
  return JSON.parse(child.stdout.trim());
}
async function main() {
  if (runnerIndex >= 0) return runnerMain();
  const temporary = await mkdtemp(path.join(os.tmpdir(), "docx-native-benchmark-"));
  try {
    const runs = Number(process.env.DOCXRAY_BENCHMARK_RUNS ?? 30);
    const scenarios = [
      { name: "compatibility", paragraphs: 3, create: createFixtureDocx },
      { name: "small", paragraphs: 20, create: (file) => createGeneratedDocx(file, 20) },
      { name: "medium", paragraphs: 1_000, create: (file) => createGeneratedDocx(file, 1_000) },
      { name: "large", paragraphs: 10_000, create: (file) => createGeneratedDocx(file, 10_000) }
    ];
    const results = [];
    for (const scenario of scenarios) {
      const target = path.join(temporary, `${scenario.name}.docx`);
      await scenario.create(target);
      const typescript = runChild("typescript", target, runs);
      const rustWasm = runChild("rust-wasm", target, runs);
      assert.deepEqual(rustWasm.signature, typescript.signature, `${scenario.name} normalized scan differs`);
      results.push({ name: scenario.name, paragraphs: scenario.paragraphs, fileBytes: (await stat(target)).size, typescript: { ...typescript, signature: undefined }, rustWasm: { ...rustWasm, signature: undefined }, medianSpeedup: Number((typescript.medianMs / rustWasm.medianMs).toFixed(2)), p95Speedup: Number((typescript.p95Ms / rustWasm.p95Ms).toFixed(2)) });
    }
    const native = await DocxNative.load();
    process.stdout.write(`${JSON.stringify({ status: "passed", runs, wasmBytes: (await stat(native.wasmPath)).size, results }, null, 2)}\n`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
await main();

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { strToU8, zipSync } from "fflate";
import { scanPptx } from "../dist-ts/test/typescript-scanner-reference.js";
import { createFixturePptx } from "../dist-ts/test/fixture.js";
import { SlidexNative } from "./native-client.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(scriptPath), "..");
const argumentsList = process.argv.slice(2);
const runnerIndex = argumentsList.indexOf("--runner");
const WIDTH = 12_192_000;
const HEIGHT = 6_858_000;

function percentile(sorted, ratio) {
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)];
}

function normalize(value) {
  return {
    canvas: value.canvas,
    units: value.units.map((unit) => ({
      index: unit.index,
      name: unit.name,
      hidden: unit.hidden,
      sourcePath: unit.sourcePath,
      shapes: unit.shapes.map((shape) => ({
        id: shape.id,
        name: shape.name,
        kind: shape.kind,
        unitIndex: shape.unitIndex,
        groupPath: shape.groupPath ?? [],
        box: shape.box,
        text: shape.text ?? "",
        metrics: shape.metrics ?? {}
      }))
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

function slideXml(shapeCount, slideIndex) {
  const shapes = [];
  for (let index = 0; index < shapeCount; index += 1) {
    const column = index % 30;
    const row = Math.floor(index / 30);
    const left = Math.round(WIDTH * (0.01 + column * 0.032));
    const top = Math.round(HEIGHT * (0.03 + row * 0.075));
    const width = Math.round(WIDTH * 0.022);
    const height = Math.round(HEIGHT * 0.055);
    const text = `Slide ${slideIndex} shape ${index + 1}`;
    shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${index + 2}" name="Shape${index + 1}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${left}" y="${top}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" rIns="91440" tIns="45720" bIns="45720"/><a:lstStyle/><a:p><a:r><a:rPr sz="1400"/><a:t>${text}</a:t></a:r><a:endParaRPr sz="1400"/></a:p></p:txBody></p:sp>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join("")}</p:spTree></p:cSld></p:sld>`;
}

async function createGeneratedPptx(filePath, slideCount, shapeCount) {
  const slides = [];
  const relationships = [];
  const files = {};
  for (let index = 1; index <= slideCount; index += 1) {
    slides.push(`<p:sldId id="${255 + index}" r:id="rId${index}"/>`);
    relationships.push(`<Relationship Id="rId${index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index}.xml"/>`);
    files[`ppt/slides/slide${index}.xml`] = strToU8(slideXml(shapeCount, index));
  }
  files["[Content_Types].xml"] = strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-presentationml.presentation.main+xml"/></Types>`);
  files["ppt/presentation.xml"] = strToU8(`<?xml version="1.0"?><p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst>${slides.join("")}</p:sldIdLst><p:sldSz cx="${WIDTH}" cy="${HEIGHT}"/></p:presentation>`);
  files["ppt/_rels/presentation.xml.rels"] = strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join("")}</Relationships>`);
  await writeFile(filePath, zipSync(files, { level: 6 }));
  return filePath;
}

async function runBenchmark(runner, filePath, runs) {
  const bytes = await readFile(filePath);
  const native = runner === "rust-wasm" ? await SlidexNative.load() : undefined;
  const execute = runner === "typescript"
    ? () => scanPptx(filePath, { includeHidden: true })
    : () => native.scanPptx(bytes);
  for (let index = 0; index < 3; index += 1) await execute();
  const durations = [];
  let result;
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    result = await execute();
    durations.push(performance.now() - started);
  }
  durations.sort((left, right) => left - right);
  return {
    runner,
    runs,
    medianMs: durations[Math.floor(durations.length / 2)],
    p95Ms: percentile(durations, 0.95),
    meanMs: durations.reduce((sum, value) => sum + value, 0) / durations.length,
    maxRssKb: process.resourceUsage().maxRSS,
    signature: normalize(result)
  };
}

async function runnerMain() {
  const runner = argumentsList[runnerIndex + 1];
  const filePath = path.resolve(argumentsList[argumentsList.indexOf("--file") + 1]);
  const runs = Number(argumentsList[argumentsList.indexOf("--runs") + 1] ?? 30);
  process.stdout.write(`${JSON.stringify(await runBenchmark(runner, filePath, runs))}\n`);
}

function runChild(runner, filePath, runs) {
  const child = spawnSync(process.execPath, [scriptPath, "--runner", runner, "--file", filePath, "--runs", String(runs)], {
    cwd: packageRoot,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 128 * 1024 * 1024
  });
  if (child.status !== 0) throw new Error(child.stderr || child.stdout || `${runner} benchmark failed`);
  return JSON.parse(child.stdout.trim());
}

async function main() {
  if (runnerIndex >= 0) return runnerMain();
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-native-benchmark-"));
  try {
    const runs = Number(process.env.SLIDEX_BENCHMARK_RUNS ?? 30);
    const scenarios = [
      { name: "compatibility", create: (file) => createFixturePptx(file), slides: 3, shapes: 5 },
      { name: "small", create: (file) => createGeneratedPptx(file, 1, 20), slides: 1, shapes: 20 },
      { name: "medium", create: (file) => createGeneratedPptx(file, 10, 100), slides: 10, shapes: 1000 },
      { name: "large", create: (file) => createGeneratedPptx(file, 25, 300), slides: 25, shapes: 7500 }
    ];
    const results = [];
    for (const scenario of scenarios) {
      const target = path.join(temporary, `${scenario.name}.pptx`);
      await scenario.create(target);
      const typescript = runChild("typescript", target, runs);
      const rustWasm = runChild("rust-wasm", target, runs);
      assert.deepEqual(rustWasm.signature, typescript.signature, `${scenario.name} normalized scan differs`);
      results.push({
        name: scenario.name,
        slides: scenario.slides,
        shapes: scenario.shapes,
        fileBytes: (await stat(target)).size,
        typescript: { ...typescript, signature: undefined },
        rustWasm: { ...rustWasm, signature: undefined },
        medianSpeedup: Number((typescript.medianMs / rustWasm.medianMs).toFixed(2)),
        p95Speedup: Number((typescript.p95Ms / rustWasm.p95Ms).toFixed(2))
      });
    }
    const native = await SlidexNative.load();
    process.stdout.write(`${JSON.stringify({ status: "passed", runs, wasmBytes: (await stat(native.wasmPath)).size, results }, null, 2)}\n`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await main();

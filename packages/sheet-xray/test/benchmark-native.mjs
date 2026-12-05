import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { strToU8, zipSync } from "fflate";
import { scanSheet } from "../dist-ts/src/scanner.js";
import { createFixtureXlsx } from "../dist-ts/test/fixture.js";
import { SheetXrayNative } from "./native-client.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(scriptPath), "..");
const argumentsList = process.argv.slice(2);
const runnerIndex = argumentsList.indexOf("--runner");

function percentile(sorted, ratio) {
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)];
}

function normalize(result) {
  return {
    units: result.units.map((unit) => ({
      index: unit.index,
      name: unit.name,
      hidden: unit.hidden,
      sourcePath: unit.sourcePath,
      shapes: unit.shapes.map((shape) => ({
        id: shape.id,
        name: shape.name,
        text: shape.text,
        metrics: {
          address: shape.metrics?.address,
          row: shape.metrics?.row,
          column: shape.metrics?.column,
          valueType: shape.metrics?.valueType,
          hasFormula: shape.metrics?.hasFormula
        }
      }))
    })),
    anomalies: result.anomalies.map((anomaly) => ({
      code: anomaly.code,
      severity: anomaly.severity,
      unitIndex: anomaly.unitIndex,
      targetIds: [...anomaly.targetIds].sort()
    })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  };
}

async function createFixture(filePath, rowCount) {
  const rows = [];
  for (let row = 1; row <= rowCount; row += 1) {
    const formula = row > 1 && row % 997 === 0 ? `<f>B${row - 1}</f>` : "";
    rows.push(`<row r="${row}"><c r="A${row}"><v>${row}</v></c><c r="B${row}" t="s"><v>${row % 2}</v></c><c r="C${row}">${formula}<v>${row}</v></c></row>`);
  }
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
    "xl/sharedStrings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Alpha</t></si><si><t>This text is deliberately wider than the narrow column.</t></si></sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="2" max="2" width="8" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData></worksheet>`)
  };
  await writeFile(filePath, zipSync(files, { level: 6 }));
}

async function runBenchmark(runner, filePath, runs) {
  const bytes = await readFile(filePath);
  const native = runner === "rust-wasm" ? await SheetXrayNative.load() : undefined;
  const execute = runner === "integrated"
    ? () => scanSheet(filePath, { includeHidden: true })
    : () => native.scanXlsx(bytes);
  for (let index = 0; index < 3; index += 1) await execute();
  const durations = [];
  let result;
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    result = await execute();
    durations.push(performance.now() - started);
  }
  durations.sort((left, right) => left - right);
  const total = durations.reduce((sum, value) => sum + value, 0);
  return {
    runner,
    runs,
    medianMs: durations[Math.floor(durations.length / 2)],
    p95Ms: percentile(durations, 0.95),
    meanMs: total / durations.length,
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
    maxBuffer: 64 * 1024 * 1024
  });
  if (child.status !== 0) throw new Error(child.stderr || child.stdout || `${runner} benchmark failed`);
  return JSON.parse(child.stdout.trim());
}

async function main() {
  if (runnerIndex >= 0) return runnerMain();
  const temporary = await mkdtemp(path.join(os.tmpdir(), "sheet-xray-native-benchmark-"));
  try {
    const runs = Number(process.env.SHEETXRAY_BENCHMARK_RUNS ?? 30);
    const scenarios = [
      { name: "compatibility", rows: 3, create: createFixtureXlsx },
      { name: "small", rows: 10, create: createFixture },
      { name: "medium", rows: 1_000, create: createFixture },
      { name: "large", rows: 10_000, create: createFixture }
    ];
    const results = [];
    for (const scenario of scenarios) {
      const fixturePath = path.join(temporary, `${scenario.name}.xlsx`);
      await scenario.create(fixturePath, scenario.rows);
      const integrated = runChild("integrated", fixturePath, runs);
      const rustWasm = runChild("rust-wasm", fixturePath, runs);
      assert.deepEqual(rustWasm.signature, integrated.signature, `${scenario.name} normalized scan output differs`);
      results.push({
        name: scenario.name,
        rows: scenario.rows,
        fileBytes: (await stat(fixturePath)).size,
        integrated: { ...integrated, signature: undefined },
        rustWasm: { ...rustWasm, signature: undefined },
        medianOverhead: Number((integrated.medianMs / rustWasm.medianMs).toFixed(2)),
        p95Overhead: Number((integrated.p95Ms / rustWasm.p95Ms).toFixed(2))
      });
    }
    const native = await SheetXrayNative.load();
    const wasmBytes = (await stat(native.wasmPath)).size;
    process.stdout.write(`${JSON.stringify({ status: "passed", runs, wasmBytes, results }, null, 2)}\n`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await main();

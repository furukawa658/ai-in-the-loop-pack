import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { impactSheet } from "./impact.js";
import { mapSheet } from "./mapper.js";
import { patchSheet } from "./patcher.js";
import { planRepairs } from "./planner.js";
import { scanSheet } from "./scanner.js";
import { traceSheet, type SheetTraceDirection } from "./tracer.js";

function flagValue(argumentsList: string[], flag: string): string | undefined {
  const index = argumentsList.indexOf(flag);
  return index >= 0 ? argumentsList[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  sheet-xray scan <workbook.xlsx|data.csv> [--json <report.json>] [--include-hidden] [--delimiter <value>] [--fail-on-error]",
    "  sheet-xray map <workbook.xlsx|data.csv> [--json <map.json>] [--include-hidden]",
    "  sheet-xray trace <workbook.xlsx|data.csv> <sheet> <address> [--direction <precedents|dependents|both>] [--max-depth <n>] [--max-nodes <n>] [--include-hidden] [--diagram] [--json <trace.json>]",
    "  sheet-xray impact <workbook.xlsx|data.csv> <sheet> <cell|range|column> [--max-depth <n>] [--max-nodes <n>] [--max-listed <n>] [--include-hidden] [--json <impact.json>]",
    "  sheet-xray plan <workbook.xlsx|data.csv> [--include-hidden] [--json <plan.json>]",
    "  sheet-xray patch <workbook.xlsx> [--auto-fit-columns] [--fit-page-width] [--freeze-header] [--apply --output <patched.xlsx>]",
    "  sheet-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function readReport(reportPath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as ScanResult;
}

async function main(): Promise<void> {
  const [command, ...argumentsList] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (command === "scan") {
    const targetPath = argumentsList[0];
    if (!targetPath) {
      throw new Error("scan requires <workbook.xlsx|data.csv>.");
    }
    const result = await scanSheet(targetPath, {
      includeHidden: argumentsList.includes("--include-hidden"),
      csvDelimiter: flagValue(argumentsList, "--delimiter")
    });
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    if (argumentsList.includes("--fail-on-error") && result.summary.errorCount > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "map") {
    const targetPath = argumentsList[0];
    if (!targetPath) throw new Error("map requires <workbook.xlsx|data.csv>.");
    const result = await mapSheet(targetPath, { includeHidden: argumentsList.includes("--include-hidden") });
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    return;
  }

  if (command === "trace") {
    const targetPath = argumentsList[0];
    const sheet = argumentsList[1];
    const address = argumentsList[2];
    if (!targetPath || !sheet || !address) throw new Error("trace requires <workbook.xlsx|data.csv> <sheet> <address>.");
    const direction = flagValue(argumentsList, "--direction") ?? "both";
    if (!(["precedents", "dependents", "both"] as string[]).includes(direction)) {
      throw new Error(`Unsupported trace direction: ${direction}.`);
    }
    const maxDepthValue = flagValue(argumentsList, "--max-depth");
    const maxNodesValue = flagValue(argumentsList, "--max-nodes");
    const result = await traceSheet(targetPath, {
      sheet,
      address,
      direction: direction as SheetTraceDirection,
      includeHidden: argumentsList.includes("--include-hidden"),
      maxDepth: maxDepthValue ? Number(maxDepthValue) : undefined,
      maxNodes: maxNodesValue ? Number(maxNodesValue) : undefined,
      includeDiagram: argumentsList.includes("--diagram")
    });
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    return;
  }

  if (command === "impact") {
    const targetPath = argumentsList[0];
    const sheet = argumentsList[1];
    const target = argumentsList[2];
    if (!targetPath || !sheet || !target) throw new Error("impact requires <workbook.xlsx|data.csv> <sheet> <cell|range|column>.");
    const maxDepthValue = flagValue(argumentsList, "--max-depth");
    const maxNodesValue = flagValue(argumentsList, "--max-nodes");
    const maxListedValue = flagValue(argumentsList, "--max-listed");
    const result = await impactSheet(targetPath, {
      sheet,
      target,
      includeHidden: argumentsList.includes("--include-hidden"),
      maxDepth: maxDepthValue ? Number(maxDepthValue) : undefined,
      maxNodes: maxNodesValue ? Number(maxNodesValue) : undefined,
      maxListedCells: maxListedValue ? Number(maxListedValue) : undefined
    });
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    return;
  }

  if (command === "plan") {
    const targetPath = argumentsList[0];
    if (!targetPath) throw new Error("plan requires <workbook.xlsx|data.csv>.");
    const report = await scanSheet(targetPath, { includeHidden: argumentsList.includes("--include-hidden") });
    const result = await planRepairs(targetPath, report);
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    if (result.status === "rejected") process.exitCode = 1;
    return;
  }

  if (command === "patch") {
    const targetPath = argumentsList[0];
    if (!targetPath) throw new Error("patch requires <workbook.xlsx>.");
    const apply = argumentsList.includes("--apply");
    const outputPath = flagValue(argumentsList, "--output");
    if (apply && !outputPath) throw new Error("patch --apply requires --output <patched.xlsx>.");
    const report = await scanSheet(targetPath, { includeHidden: true });
    const result = await patchSheet(targetPath, report, {
      autoFitColumns: argumentsList.includes("--auto-fit-columns"),
      fitPageWidth: argumentsList.includes("--fit-page-width"),
      freezeHeader: argumentsList.includes("--freeze-header"),
      apply,
      outputPath
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === "rejected") process.exitCode = 1;
    return;
  }

  if (command === "diff") {
    const basePath = argumentsList[0];
    const targetPath = argumentsList[1];
    if (!basePath || !targetPath) {
      throw new Error("diff requires <before.json> <after.json>.");
    }
    const result = diffScanResults(await readReport(basePath), await readReport(targetPath));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (argumentsList.includes("--fail-on-regressed") && result.regressed.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`SHEET-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

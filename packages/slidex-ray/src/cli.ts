import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { scanPptx } from "./scanner.js";

function flagValue(argumentsList: string[], flag: string): string | undefined {
  const index = argumentsList.indexOf(flag);
  return index >= 0 ? argumentsList[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  slidex-ray scan <deck.pptx> [--json <report.json>] [--fail-on-error]",
    "  slidex-ray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function readScanReport(reportPath: string): Promise<ScanResult> {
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
      throw new Error("scan requires <deck.pptx>.");
    }
    const result = await scanPptx(targetPath);
    const outputPath = flagValue(argumentsList, "--json");
    const payload = `${JSON.stringify(result, null, 2)}\n`;
    if (outputPath) {
      const resolvedOutput = path.resolve(outputPath);
      await mkdir(path.dirname(resolvedOutput), { recursive: true });
      await writeFile(resolvedOutput, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    if (argumentsList.includes("--fail-on-error") && result.summary.errorCount > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "diff") {
    const basePath = argumentsList[0];
    const targetPath = argumentsList[1];
    if (!basePath || !targetPath) {
      throw new Error("diff requires <before.json> <after.json>.");
    }
    const result = diffScanResults(await readScanReport(basePath), await readScanReport(targetPath));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (argumentsList.includes("--fail-on-regressed") && result.regressed.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`SLIDEX-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

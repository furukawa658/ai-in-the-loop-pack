import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults } from "@ai-in-the-loop/xray-core";
import { readFile } from "node:fs/promises";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { scanDocument } from "./scanner.js";

function flagValue(argumentsList: string[], flag: string): string | undefined {
  const index = argumentsList.indexOf(flag);
  return index >= 0 ? argumentsList[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  doc-xray scan <document.md|document.docx> [--json <report.json>] [--max-bytes <bytes>] [--fail-on-error]",
    "  doc-xray diff <before.json> <after.json> [--fail-on-regressed]"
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
    if (!targetPath) throw new Error("scan requires <document.md>.");
    const maxBytesRaw = flagValue(argumentsList, "--max-bytes");
    const maxBytes = maxBytesRaw ? Number(maxBytesRaw) : undefined;
    if (maxBytesRaw && (!Number.isInteger(maxBytes) || (maxBytes ?? 0) <= 0)) {
      throw new Error("--max-bytes must be a positive integer.");
    }
    const result = await scanDocument(targetPath, { maxBytes });
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, output, "utf8");
    } else {
      process.stdout.write(output);
    }
    if (argumentsList.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "diff") {
    const beforePath = argumentsList[0];
    const afterPath = argumentsList[1];
    if (!beforePath || !afterPath) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await readReport(beforePath), await readReport(afterPath));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (argumentsList.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`DOC-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

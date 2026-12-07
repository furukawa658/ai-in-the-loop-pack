import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairJava } from "./repair.js";
import { scanJava, type JavaScanOptions } from "./scanner.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function options(args: string[]): JavaScanOptions {
  const maxBytes = Number(flag(args, "--max-bytes"));
  const maxFiles = Number(flag(args, "--max-files"));
  return {
    maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : undefined,
    maxFiles: Number.isFinite(maxFiles) && maxFiles > 0 ? maxFiles : undefined
  };
}

function usage(): string {
  return [
    "Usage:",
    "  java-xray scan <file.java|directory> [--json report.json] [--fail-on-error] [--max-bytes 2097152] [--max-files 200]",
    "  java-xray repair <file.java|directory>",
    "  java-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function readReport(filePath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(filePath), "utf8")) as ScanResult;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (command === "scan") {
    const target = args[0];
    if (!target) throw new Error("scan requires a .java file or directory.");
    const result = await scanJava(target, options(args));
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flag(args, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, output, "utf8");
    } else {
      process.stdout.write(output);
    }
    if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "repair") {
    const target = args[0];
    if (!target) throw new Error("repair requires a .java file or directory.");
    process.stdout.write(`${JSON.stringify(await repairJava(target), null, 2)}\n`);
    return;
  }
  if (command === "diff") {
    if (!args[0] || !args[1]) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await readReport(args[0]), await readReport(args[1]));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (args.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`JAVA-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

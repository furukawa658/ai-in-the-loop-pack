import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import type { CsharpScanOptions } from "./model.js";
import { verifyCsharpChange } from "./change.js";
import { scanCsharpProject } from "./project.js";
import { repairCsharp } from "./repair.js";
import { toSarif } from "./sarif.js";
import { scanCsharp } from "./scanner.js";
import { inspectCsharpStructure } from "./structure.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function options(args: string[]): CsharpScanOptions {
  const raw = flag(args, "--max-files");
  if (raw === undefined) return { maxFiles: 1000 };
  const maxFiles = Number(raw);
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 10000) throw new Error("--max-files must be an integer from 1 to 10000.");
  return { maxFiles };
}

function usage(): string {
  return [
    "Usage:",
    "  csharp-xray scan <file|directory> [--json report.json] [--format sarif] [--fail-on-error] [--max-files 1000]",
    "  csharp-xray repair <file> [--max-files 1000]",
    "  csharp-xray scan-project <directory> [--json report.json] [--format sarif] [--fail-on-error] [--max-files 1000]",
    "  csharp-xray verify-change <directory> [--base-ref HEAD] [--format sarif] [--fail-on-error]",
    "  csharp-xray inspect-structure <file>",
    "  csharp-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function readReport(file: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult;
}

async function outputJson(value: unknown, args: string[]): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  const outputPath = flag(args, "--json");
  if (!outputPath) {
    process.stdout.write(json);
    return;
  }
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, json, "utf8");
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (command === "scan" || command === "scan-project") {
    const target = args[0];
    if (!target) throw new Error(`${command} requires a file or directory.`);
    const format = flag(args, "--format") ?? "json";
    if (format !== "json" && format !== "sarif") throw new Error("--format must be json or sarif.");
    if (command === "scan" && /\.(?:cs|csproj|config)$/i.test(target)) {
      const result = await scanCsharp(target, options(args));
      await outputJson(format === "sarif" ? toSarif(result) : result, args);
      if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    } else {
      const result = await scanCsharpProject(target, options(args));
      await outputJson(format === "sarif" ? toSarif(result.scan) : result.scan, args);
      if (args.includes("--fail-on-error") && result.scan.summary.errorCount > 0) process.exitCode = 1;
    }
    return;
  }
  if (command === "verify-change") {
    if (!args[0]) throw new Error("verify-change requires a project directory.");
    const format = flag(args, "--format") ?? "json";
    if (format !== "json" && format !== "sarif") throw new Error("--format must be json or sarif.");
    const result = await verifyCsharpChange(args[0], flag(args, "--base-ref") ?? "HEAD");
    await outputJson(format === "sarif" ? toSarif(result.scan) : result, args);
    if (args.includes("--fail-on-error") && result.scan.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "repair") {
    if (!args[0]) throw new Error("repair requires a C# file.");
    const result = await repairCsharp(args[0], options(args));
    await outputJson(result, args);
    if (!result.guard.allowed) process.exitCode = 1;
    return;
  }
  if (command === "inspect-structure") {
    if (!args[0]) throw new Error("inspect-structure requires a C# file or project file.");
    await outputJson(await inspectCsharpStructure(args[0]), args);
    return;
  }
  if (command === "diff") {
    if (!args[0] || !args[1]) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await readReport(args[0]), await readReport(args[1]));
    await outputJson(result, args);
    if (args.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`CSHARP-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

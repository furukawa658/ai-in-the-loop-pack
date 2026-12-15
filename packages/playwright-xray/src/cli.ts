import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairPlaywright, scanPlaywright, type PlaywrightScanOptions } from "./scanner.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function options(args: string[]): PlaywrightScanOptions {
  const direct = flag(args, "--max-direct-locators");
  const timeout = flag(args, "--max-timeout-ms");
  return {
    maxDirectLocatorsInSpec: direct === undefined ? 3 : Number(direct),
    maxAllowedTimeoutMs: timeout === undefined ? 10_000 : Number(timeout)
  };
}

function usage(): string {
  return [
    "Usage:",
    "  playwright-xray scan <file|directory> [--json report.json] [--fail-on-error] [--max-direct-locators 3] [--max-timeout-ms 10000]",
    "  playwright-xray repair <file> [--max-direct-locators 3] [--max-timeout-ms 10000]",
    "  playwright-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

function supported(fileName: string): boolean {
  return /\.(?:spec|test)\.[jt]sx?$/i.test(fileName);
}

async function discover(target: string, found: string[] = [], depth = 0, root = target): Promise<string[]> {
  if (depth > 8 || found.length >= 200) return found;
  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch (error: unknown) {
    if (target === root) throw error;
    return found;
  }
  for (const entry of entries) {
    if ([".git", "node_modules", "dist", "dist-ts", "build", "coverage", "playwright-report", "test-results"].includes(entry.name)) continue;
    const absolute = path.join(target, entry.name);
    if (entry.isDirectory()) await discover(absolute, found, depth + 1, root);
    else if (entry.isFile() && supported(entry.name)) found.push(absolute);
  }
  return found;
}

async function report(file: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (command === "scan") {
    const target = args[0];
    if (!target) throw new Error("scan requires a Playwright test file or directory.");
    const absolute = path.resolve(target);
    const information = await stat(absolute);
    if (!information.isFile() && !information.isDirectory()) {
      throw new Error(`scan target must be a regular file or directory: ${absolute}`);
    }
    const files = information.isFile() ? [absolute] : await discover(absolute);
    const results = await Promise.all(files.sort().map((file) => scanPlaywright(file, options(args))));
    const payload = results.length === 1 ? results[0] : {
      scannedCount: results.length,
      summary: {
        errorCount: results.reduce((sum, result) => sum + result.summary.errorCount, 0),
        warningCount: results.reduce((sum, result) => sum + result.summary.warningCount, 0)
      },
      results
    };
    const output = `${JSON.stringify(payload, null, 2)}\n`;
    const outputPath = flag(args, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, output, "utf8");
    } else {
      process.stdout.write(output);
    }
    if (args.includes("--fail-on-error") && results.some((result) => result.summary.errorCount > 0)) process.exitCode = 1;
    return;
  }

  if (command === "repair") {
    const target = args[0];
    if (!target) throw new Error("repair requires a Playwright test file.");
    process.stdout.write(`${JSON.stringify(await repairPlaywright(target, options(args)), null, 2)}\n`);
    return;
  }

  if (command === "diff") {
    if (!args[0] || !args[1]) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await report(args[0]), await report(args[1]));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (args.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`PLAYWRIGHT-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

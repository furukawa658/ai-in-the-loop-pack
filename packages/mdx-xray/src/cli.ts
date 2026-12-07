import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairMdx, scanMdx, type MdxScanOptions } from "./scanner.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function options(args: string[]): MdxScanOptions {
  return {
    requiredFrontmatterKeys: flag(args, "--required-frontmatter")?.split(",").map((value) => value.trim()).filter(Boolean) ?? ["title"],
    globalComponents: flag(args, "--global-components")?.split(",").map((value) => value.trim()).filter(Boolean) ?? []
  };
}

function usage(): string {
  return [
    "Usage:",
    "  mdx-xray scan <file.mdx|directory> [--json report.json] [--fail-on-error] [--required-frontmatter title,description] [--global-components Callout,Tabs]",
    "  mdx-xray repair <file.mdx>",
    "  mdx-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function discover(target: string, found: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 8 || found.length >= 200) return found;
  const entries = await readdir(target, { withFileTypes: true });
  for (const entry of entries) {
    if ([".git", "node_modules", "dist", "dist-ts"].includes(entry.name)) continue;
    const absolute = path.join(target, entry.name);
    if (entry.isDirectory()) await discover(absolute, found, depth + 1);
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".mdx") found.push(absolute);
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
    if (!target) throw new Error("scan requires an MDX file or directory.");
    const absolute = path.resolve(target);
    const files = path.extname(absolute).toLowerCase() === ".mdx" ? [absolute] : await discover(absolute);
    const results = await Promise.all(files.sort().map((file) => scanMdx(file, options(args))));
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
    if (!target) throw new Error("repair requires an MDX file.");
    process.stdout.write(`${JSON.stringify(await repairMdx(target, options(args)), null, 2)}\n`);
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
  process.stderr.write(`MDX-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { inspectBlazorImpact, inspectBlazorMap, scanBlazorProject } from "./project.js";
import { repairBlazorTarget } from "./repair.js";
import { scaffoldBlazor } from "./scaffold.js";
import { scanBlazor } from "./scanner.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function numberFlag(args: string[], name: string, fallback: number): number {
  const raw = flag(args, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 10000) throw new Error(`${name} must be an integer from 1 to 10000.`);
  return value;
}

function usage(): string {
  return [
    "Usage:",
    "  blazor-xray scan <file|directory> [--json report.json] [--fail-on-error] [--max-files 1000]",
    "  blazor-xray heal <file|directory> [--json result.json] [--render-mode InteractiveServer]",
    "  blazor-xray map <directory> [--json map.json]",
    "  blazor-xray impact <directory> <component> [--json impact.json]",
    "  blazor-xray scaffold <directory> <ComponentName> <route> [--overwrite]",
    "  blazor-xray diff <before.json> <after.json> [--fail-on-regressed]",
    "  blazor-xray --mcp"
  ].join("\n");
}

async function outputJson(value: unknown, args: string[]): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  const outputPath = flag(args, "--json");
  if (!outputPath) { process.stdout.write(json); return; }
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, json, "utf8");
}

async function readReport(filePath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(filePath), "utf8")) as ScanResult;
}

function renderMode(args: string[]): "InteractiveServer" | "InteractiveWebAssembly" | "InteractiveAuto" | undefined {
  const value = flag(args, "--render-mode");
  if (!value) return undefined;
  if (value !== "InteractiveServer" && value !== "InteractiveWebAssembly" && value !== "InteractiveAuto") throw new Error("--render-mode must be InteractiveServer, InteractiveWebAssembly, or InteractiveAuto.");
  return value;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "--mcp") { await import("./mcp.js"); return; }
  if (!command || command === "--help") { process.stdout.write(`${usage()}\n`); return; }
  const maxFiles = numberFlag(args, "--max-files", 1000);
  if (command === "scan") {
    if (!args[0]) throw new Error("scan requires a file or directory.");
    const information = await stat(args[0]);
    const result = information.isDirectory() ? (await scanBlazorProject(args[0], { maxFiles })).scan : await scanBlazor(args[0]);
    await outputJson(result, args);
    if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "heal") {
    if (!args[0]) throw new Error("heal requires a file or directory.");
    await outputJson(await repairBlazorTarget(args[0], { maxFiles, defaultRenderMode: renderMode(args) }), args);
    return;
  }
  if (command === "map") {
    if (!args[0]) throw new Error("map requires a project directory.");
    await outputJson(await inspectBlazorMap(args[0], { maxFiles }), args);
    return;
  }
  if (command === "impact") {
    if (!args[0] || !args[1]) throw new Error("impact requires <directory> <component>.");
    await outputJson(await inspectBlazorImpact(args[0], args[1], { maxFiles }), args);
    return;
  }
  if (command === "scaffold") {
    if (!args[0] || !args[1] || !args[2]) throw new Error("scaffold requires <directory> <ComponentName> <route>.");
    await outputJson(await scaffoldBlazor(args[0], args[1], args[2], args.includes("--overwrite")), args);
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
  process.stderr.write(`BLAZOR-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

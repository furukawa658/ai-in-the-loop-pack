import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { repairPdf, scanPdf } from "./scanner.js";
function flag(args: string[], name: string): string | undefined { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; }
function usage(): string { return ["Usage:", "  pdf-xray scan <document.pdf> [--json report.json] [--fail-on-error]", "  pdf-xray repair <document.pdf>", "  pdf-xray diff <before.json> <after.json> [--fail-on-regressed]"].join("\n"); }
async function report(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { process.stdout.write(`${usage()}\n`); return; }
  if (command === "scan") {
    if (!args[0]) throw new Error("scan requires <document.pdf>.");
    const result = await scanPdf(args[0]);
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flag(args, "--json");
    if (outputPath) { const resolved = path.resolve(outputPath); await mkdir(path.dirname(resolved), { recursive: true }); await writeFile(resolved, output, "utf8"); } else process.stdout.write(output);
    if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "repair") { if (!args[0]) throw new Error("repair requires <document.pdf>."); process.stdout.write(`${JSON.stringify(await repairPdf(args[0]), null, 2)}\n`); return; }
  if (command === "diff") { if (!args[0] || !args[1]) throw new Error("diff requires <before.json> <after.json>."); const result = diffScanResults(await report(args[0]), await report(args[1])); process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); if (args.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1; return; }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}
main().catch((error: unknown) => { process.stderr.write(`PDF-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; });

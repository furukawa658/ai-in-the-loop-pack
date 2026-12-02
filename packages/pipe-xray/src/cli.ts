import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { scanWorkflow } from "./scanner.js";

function flag(args: string[], name: string): string | undefined { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; }
function usage(): string { return ["Usage:", "  pipe-xray scan <workflow.yml> [--workspace <root>] [--json <report.json>] [--fail-on-error]", "  pipe-xray diff <before.json> <after.json> [--fail-on-regressed]"].join("\n"); }
async function report(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { process.stdout.write(`${usage()}\n`); return; }
  if (command === "scan") {
    const target = args[0];
    if (!target) throw new Error("scan requires <workflow.yml>.");
    const result = await scanWorkflow(target, { workspaceRoot: flag(args, "--workspace") });
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flag(args, "--json");
    if (outputPath) { const resolved = path.resolve(outputPath); await mkdir(path.dirname(resolved), { recursive: true }); await writeFile(resolved, output, "utf8"); }
    else process.stdout.write(output);
    if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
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
main().catch((error: unknown) => { process.stderr.write(`PIPE-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; });

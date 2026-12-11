import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { diagramxCompose, type DiagramComposeInput, type DiagramFormat } from "./composer.js";
import { repairDiagram, scanDiagram } from "./scanner.js";

function flag(args: string[], name: string): string | undefined { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; }
function usage(): string { return ["Usage:", "  diagram-xray compose <graph.json> [--format mermaid|drawio] [--out diagram.mmd|diagram.drawio]", "  diagram-xray scan <diagram.mmd|diagram.svg|diagram.drawio|diagram.dio|document.md> [--json report.json] [--fail-on-error]", "  diagram-xray repair <diagram.mmd|diagram.drawio|diagram.dio|document.md>", "  diagram-xray diff <before.json> <after.json> [--fail-on-regressed]"].join("\n"); }
async function report(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { process.stdout.write(`${usage()}\n`); return; }
  if (command === "compose") {
    const source = args[0];
    if (!source) throw new Error("compose requires a logical graph JSON file.");
    const input = JSON.parse(await readFile(path.resolve(source), "utf8")) as DiagramComposeInput;
    const format = flag(args, "--format");
    if (format) input.format = format as DiagramFormat;
    const result = diagramxCompose(input);
    const outputPath = flag(args, "--out");
    if (outputPath && result.status === "compiled") {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, `${result.artifact}\n`, "utf8");
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "compiled") process.exitCode = 1;
    return;
  }
  if (command === "scan") {
    const target = args[0];
    if (!target) throw new Error("scan requires a diagram file.");
    const result = await scanDiagram(target);
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flag(args, "--json");
    if (outputPath) { const resolved = path.resolve(outputPath); await mkdir(path.dirname(resolved), { recursive: true }); await writeFile(resolved, output, "utf8"); } else process.stdout.write(output);
    if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "repair") {
    const target = args[0];
    if (!target) throw new Error("repair requires a Mermaid source file.");
    process.stdout.write(`${JSON.stringify(await repairDiagram(target), null, 2)}\n`);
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
main().catch((error: unknown) => { process.stderr.write(`DIAGRAM-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; });

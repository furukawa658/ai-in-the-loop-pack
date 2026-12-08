import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults } from "@ai-in-the-loop/xray-core";
import { repairRust } from "./repair.js";
import { scanRust } from "./scanner.js";

function flag(arguments_: string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  return index >= 0 ? arguments_[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  rust-xray scan <file|directory> [--json report.json] [--fail-on-error] [--add-missing-deps]",
    "  rust-xray heal <file|directory> [--json report.json] [--rules RUST-001,RUST-009] [--add-missing-deps]",
    "  rust-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function output(value: unknown, arguments_: string[]): Promise<void> {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const destination = flag(arguments_, "--json");
  if (!destination) {
    process.stdout.write(text);
    return;
  }
  const resolved = path.resolve(destination);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, text, "utf8");
}

async function main(): Promise<void> {
  const [command, ...arguments_] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const addMissingDeps = arguments_.includes("--add-missing-deps");
  const rawRules = flag(arguments_, "--rules");
  const rules = rawRules?.split(",").map((rule) => rule.trim()).filter(Boolean);
  if (command === "scan") {
    if (!arguments_[0]) throw new Error("scan requires a Rust file or directory.");
    const snapshot = await scanRust(arguments_[0], { addMissingDeps, rules });
    await output(snapshot.scan, arguments_);
    if (arguments_.includes("--fail-on-error") && snapshot.scan.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "heal") {
    if (!arguments_[0]) throw new Error("heal requires a Rust file or directory.");
    await output(await repairRust(arguments_[0], { addMissingDeps, rules }), arguments_);
    return;
  }
  if (command === "diff") {
    if (!arguments_[0] || !arguments_[1]) throw new Error("diff requires <before.json> <after.json>.");
    const before = JSON.parse(await readFile(path.resolve(arguments_[0]), "utf8"));
    const after = JSON.parse(await readFile(path.resolve(arguments_[1]), "utf8"));
    const result = diffScanResults(before, after);
    await output(result, arguments_);
    if (arguments_.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`RUST-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

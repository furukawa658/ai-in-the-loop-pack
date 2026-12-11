import { writeFile } from "node:fs/promises";
import path from "node:path";
import { renderScanMarkdown } from "@ai-in-the-loop/xray-core";
import { healPython } from "./heal.js";
import { runPythonImpact } from "./impact.js";
import { runPythonMap } from "./map.js";
import { runPythonScaffold } from "./scaffold.js";
import { scanPython } from "./scanner.js";

function numberOption(args: string[], name: string, fallback: number): number {
  const index = args.indexOf(name);
  const value = index >= 0 ? Number(args[index + 1]) : fallback;
  return Number.isFinite(value) ? value : fallback;
}

function target(root: string, raw?: string): string {
  return raw && path.isAbsolute(raw) ? raw : path.resolve(root, raw ?? ".");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "scan";
  const root = process.cwd();

  if (command === "map") {
    const result = await runPythonMap({ rootDir: target(root, args[1]), includePrivate: args.includes("--include-private"), format: "compact" });
    console.log(result.compactText);
    return;
  }
  if (command === "impact") {
    const symbol = args[1];
    if (!symbol) throw new Error("Usage: python-xray impact <symbol> [--depth N]");
    const result = await runPythonImpact({ rootDir: root, symbol, maxDepth: numberOption(args, "--depth", 2) });
    console.log(result.compactText);
    return;
  }
  if (command === "scaffold") {
    const kind = (args[1] ?? "service") as "service" | "router" | "model" | "repository" | "cli" | "test";
    const name = args[2] ?? "SampleItem";
    const result = await runPythonScaffold({ rootDir: root, kind, name, dryRun: !args.includes("--write") });
    console.log(result.code);
    return;
  }
  if (command === "heal") {
    const result = await healPython(target(root, args[1]), {
      maxRounds: numberOption(args, "--max-rounds", 3),
      dryRun: args.includes("--dry-run")
    });
    if (args.includes("--report")) {
      const reportIndex = args.indexOf("--report");
      const reportName = args[reportIndex + 1];
      const output = reportName ? path.resolve(root, reportName) : path.resolve(root, "python-xray-report.md");
      await writeFile(output, `${renderScanMarkdown(result.after)}\n\n## Heal\n\n- Applied: ${result.totalApplied}\n- Converged: ${result.converged}\n- Rolled back: ${result.rolledBack}\n`, "utf8");
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.converged && !args.includes("--allow-partial")) process.exitCode = 1;
    return;
  }

  const result = await scanPython(target(root, command === "scan" ? args[1] : command));
  console.log(JSON.stringify(result, null, 2));
  if (args.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

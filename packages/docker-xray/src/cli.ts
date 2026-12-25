import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { RULES } from "./rules.js";
import { scanDockerfile, scanDockerWorkspace } from "./scanner.js";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function usage(): string {
  return [
    "Usage:",
    "  docker-xray scan <Dockerfile|directory> [--context <dir>] [--workspace <root>] [--format json|sarif] [--json <report.json>] [--fail-on-error]",
    "  docker-xray diff <before.json> <after.json> [--fail-on-regressed]",
    "  docker-xray explain <rule-id>"
  ].join("\n");
}

async function readReport(filePath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(filePath), "utf8")) as ScanResult;
}

function sarif(results: ScanResult[], root: string): Record<string, unknown> {
  const codes = [...new Set(results.flatMap((result) => result.anomalies.map((anomaly) => anomaly.code)))].sort();
  return {
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "DOCKER-X-RAY",
          rules: codes.map((code) => ({
            id: code,
            name: code,
            shortDescription: { text: RULES[code]?.title ?? code },
            fullDescription: { text: RULES[code]?.rationale ?? code },
            help: { text: RULES[code]?.remediation ?? "" }
          }))
        }
      },
      results: results.flatMap((result) => result.anomalies.map((anomaly) => ({
        ruleId: anomaly.code,
        level: anomaly.severity === "error" ? "error" : anomaly.severity === "warning" ? "warning" : "note",
        message: { text: anomaly.message },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: path.relative(root, result.targetPath).replaceAll(path.sep, "/") },
            region: {
              startLine: anomaly.location?.line ?? 1,
              startColumn: anomaly.location?.column ?? 1,
              endLine: anomaly.location?.endLine ?? anomaly.location?.line ?? 1,
              endColumn: anomaly.location?.endColumn ?? (anomaly.location?.column ?? 1) + 1
            }
          }
        }],
        properties: { targetIds: anomaly.targetIds, evidence: anomaly.evidence, review: anomaly.review }
      })))
    }]
  };
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (command === "scan") {
    const target = args[0];
    if (!target || target.startsWith("--")) throw new Error("scan requires a Dockerfile or directory.");
    const workspace = flag(args, "--workspace");
    const allowedRoots = workspace ? [workspace] : [];
    const format = flag(args, "--format") ?? "json";
    if (!["json", "sarif"].includes(format)) throw new Error(`Unsupported scan format: ${format}`);
    const isDirectory = (await stat(path.resolve(target))).isDirectory();
    const report = isDirectory
      ? await scanDockerWorkspace(target, { allowedRoots })
      : await scanDockerfile(target, { allowedRoots, contextPath: flag(args, "--context") });
    const results = "results" in report ? report.results : [report];
    const sarifRoot = path.resolve(workspace ?? (isDirectory ? target : process.cwd()));
    const output = `${JSON.stringify(format === "sarif" ? sarif(results, sarifRoot) : report, null, 2)}\n`;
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
  if (command === "diff") {
    if (!args[0] || !args[1]) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await readReport(args[0]), await readReport(args[1]));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (args.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  if (command === "explain") {
    const rule = RULES[String(args[0] ?? "").toUpperCase()];
    if (!rule) throw new Error(`Unknown rule. Known rules: ${Object.keys(RULES).join(", ")}`);
    process.stdout.write(`${JSON.stringify(rule, null, 2)}\n`);
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`DOCKER-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

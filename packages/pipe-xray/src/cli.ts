import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { compareWorkflows, fixDrift, restoreDriftFix } from "./drift.js";
import { scanWorkflow } from "./scanner.js";

function flag(args: string[], name: string): string | undefined { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; }
function flags(args: string[], name: string): string[] { return args.flatMap((arg, index) => arg === name && args[index + 1] !== undefined && !args[index + 1]!.startsWith("--") ? [args[index + 1]!] : []); }
function usage(): string { return ["Usage:", "  pipe-xray scan <workflow.yml> [--workspace <root>] [--format json|sarif] [--json <report.json>] [--fail-on-error]", "  pipe-xray diff <before.json> <after.json> [--fail-on-regressed]", "  pipe-xray drift [--workspace <root>] [--pattern <publish-*.yml>] [--baseline <workflow.yml>] [--fail-on-drift]", "  pipe-xray fix-drift --setting <settingKey>... [--workspace <root>] [--pattern <p>] [--baseline <workflow.yml>] [--apply --plan-id <planId>]", "  pipe-xray restore-drift <snapshotId> [--workspace <root>]"].join("\n"); }
function group(args: string[]): { workspaceRoot?: string; pattern?: string; baselinePath?: string } { return { workspaceRoot: flag(args, "--workspace"), pattern: flag(args, "--pattern"), baselinePath: flag(args, "--baseline") }; }
async function report(file: string): Promise<ScanResult> { return JSON.parse(await readFile(path.resolve(file), "utf8")) as ScanResult; }
function sarif(result: ScanResult, workspaceRoot?: string): Record<string, unknown> {
  const rules = [...new Map(result.anomalies.map((anomaly) => [anomaly.code, anomaly])).values()];
  const root = path.resolve(workspaceRoot ?? process.cwd());
  return {
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "PIPE-X-RAY",
          rules: rules.map((anomaly) => ({
            id: anomaly.code,
            name: anomaly.code,
            shortDescription: { text: anomaly.message },
            help: anomaly.remediationHint ? { text: anomaly.remediationHint } : undefined,
            properties: { cwe: anomaly.cwe }
          }))
        }
      },
      artifacts: [{ location: { uri: path.relative(root, result.targetPath).replaceAll(path.sep, "/") } }],
      results: result.anomalies.map((anomaly) => ({
        ruleId: anomaly.code,
        level: anomaly.severity === "error" ? "error" : anomaly.severity === "warning" ? "warning" : "note",
        message: { text: anomaly.message },
        locations: [{ physicalLocation: {
          artifactLocation: { uri: path.relative(root, result.targetPath).replaceAll(path.sep, "/") },
          region: {
            startLine: anomaly.location?.line ?? 1,
            startColumn: anomaly.location?.column ?? 1,
            endLine: anomaly.location?.endLine ?? anomaly.location?.line ?? 1,
            endColumn: anomaly.location?.endColumn ?? (anomaly.location?.column ?? 1) + 1
          }
        } }],
        properties: { targetIds: anomaly.targetIds, remediation: anomaly.remediation, evidence: anomaly.evidence }
      }))
    }]
  };
}
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { process.stdout.write(`${usage()}\n`); return; }
  if (command === "scan") {
    const target = args[0];
    if (!target) throw new Error("scan requires <workflow.yml>.");
    const workspace = flag(args, "--workspace");
    const result = await scanWorkflow(target, { workspaceRoot: workspace });
    const format = flag(args, "--format") ?? "json";
    if (!["json", "sarif"].includes(format)) throw new Error(`Unsupported scan format: ${format}`);
    const output = `${JSON.stringify(format === "sarif" ? sarif(result, workspace) : result, null, 2)}\n`;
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
  if (command === "drift") {
    const result = await compareWorkflows(group(args));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (args.includes("--fail-on-drift") && result.summary.driftSettingCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "fix-drift") {
    const result = await fixDrift({ ...group(args), settings: flags(args, "--setting"), apply: args.includes("--apply"), expectedPlanId: flag(args, "--plan-id") });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === "rolled_back") process.exitCode = 1;
    return;
  }
  if (command === "restore-drift") {
    if (!args[0]) throw new Error("restore-drift requires <snapshotId>.");
    process.stdout.write(`${JSON.stringify(await restoreDriftFix({ workspaceRoot: flag(args, "--workspace"), snapshotId: args[0] }), null, 2)}\n`);
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}
main().catch((error: unknown) => { process.stderr.write(`PIPE-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; });

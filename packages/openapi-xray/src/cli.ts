import { readFile } from "node:fs/promises";
import path from "node:path";
import { checkOpenApiContract } from "./contract.js";
import { scanOpenApiProject } from "./project.js";
import { repairOpenApi } from "./repair.js";
import { probeOpenApiFile } from "./runtime.js";
import { scanOpenApi } from "./scanner.js";
import { sliceOpenApiFile } from "./slicer.js";
import { checkOpenApiSnapshot, saveOpenApiSnapshot } from "./snapshot.js";

function usage(): string {
  return `openapi-xray - deterministic OpenAPI 3.1 analyzer and contract verifier

Usage:
  openapi-xray scan <openapi.yaml|json> [--snapshot <snapshot.json>]
  openapi-xray heal <openapi.yaml|json> [--passes 3]
  openapi-xray scan-project <openapi.yaml>
  openapi-xray check-drift <openapi.yaml|json> <codeDir>
  openapi-xray check-schema <openapi.yaml|json> <codeDir>
  openapi-xray probe <openapi.yaml|json> <baseUrl> [--all-methods] [--auth <header>]
  openapi-xray slice <openapi.yaml|json> <prefix1,prefix2,...> [--out <slice.yaml>]
  openapi-xray snapshot <openapi.yaml|json> <snapshot.json>
`;
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, target, third, ...tail] = process.argv.slice(2);
  const args = process.argv.slice(2);
  if (!command || !target || command === "--help" || command === "-h") {
    process.stdout.write(usage());
    return;
  }
  const filePath = path.resolve(target);
  let payload: unknown;
  let hasError = false;

  if (command === "scan") {
    const result = await scanOpenApi(filePath);
    const snapshotPath = option(args, "--snapshot");
    if (snapshotPath) result.anomalies.push(...await checkOpenApiSnapshot(filePath, snapshotPath));
    result.summary.errorCount = result.anomalies.filter((item) => item.severity === "error").length;
    result.summary.warningCount = result.anomalies.filter((item) => item.severity === "warning").length;
    result.summary.infoCount = result.anomalies.filter((item) => item.severity === "info").length;
    payload = result;
    hasError = result.summary.errorCount > 0;
  } else if (command === "heal") {
    const result = await repairOpenApi(filePath, Number(option(args, "--passes") ?? 3));
    payload = result;
    hasError = result.after.summary.errorCount > 0;
  } else if (command === "scan-project") {
    const result = await scanOpenApiProject(filePath);
    payload = result;
    hasError = result.summary.errorCount > 0;
  } else if (command === "check-drift" || command === "check-schema") {
    if (!third) throw new Error("A code directory is required.");
    const issues = (await checkOpenApiContract(filePath, third)).filter((item) => command === "check-drift" || item.code === "OAPI-015");
    payload = { specFile: filePath, codeDir: path.resolve(third), issues };
    hasError = issues.some((item) => item.severity === "error");
  } else if (command === "probe") {
    if (!third) throw new Error("A base URL is required.");
    const result = await probeOpenApiFile(filePath, third, { safeMethodsOnly: !args.includes("--all-methods"), authHeader: option(args, "--auth"), maxResponseBytes: Number(option(args, "--max-response-bytes") ?? 1024 * 1024) });
    payload = result;
    hasError = result.issues.some((item) => item.severity === "error");
  } else if (command === "slice") {
    if (!third) throw new Error("A comma-separated route prefix list is required.");
    payload = await sliceOpenApiFile(filePath, third.split(",").map((item) => item.trim()).filter(Boolean), option(args, "--out"));
  } else if (command === "snapshot") {
    if (!third) throw new Error("An output snapshot path is required.");
    await saveOpenApiSnapshot(filePath, third);
    payload = { specFile: filePath, snapshotFile: path.resolve(third) };
  } else {
    throw new Error(`Unknown command: ${command}`);
  }

  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  if (hasError) process.exitCode = 1;
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

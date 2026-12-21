import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { diffScanResults } from "@ai-in-the-loop/xray-core";
import { readFile } from "node:fs/promises";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { createHumanHandoffPacket } from "./handoff.js";
import { scanDocument } from "./scanner.js";
import { readDocumentSlice } from "./slice.js";

function flagValue(argumentsList: string[], flag: string): string | undefined {
  const index = argumentsList.indexOf(flag);
  if (index >= 0) {
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value.`);
    return value;
  }
  const inlinePrefix = `${flag}=`;
  const inline = argumentsList.find((argument) => argument.startsWith(inlinePrefix));
  if (inline === undefined) return undefined;
  const value = inline.slice(inlinePrefix.length);
  if (!value) throw new Error(`${flag} requires a value.`);
  return value;
}

function validateSliceArguments(argumentsList: string[]): void {
  const valueFlags = new Set(["--block", "--expected-hash", "--max-chars", "--max-blocks"]);
  const booleanFlags = new Set(["--resolve-references"]);
  for (let index = 1; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index] ?? "";
    if (valueFlags.has(argument)) {
      const value = argumentsList[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
      index += 1;
      continue;
    }
    const equals = argument.indexOf("=");
    const flag = equals >= 0 ? argument.slice(0, equals) : argument;
    if (equals >= 0 && valueFlags.has(flag) && argument.slice(equals + 1)) continue;
    if (booleanFlags.has(argument)) continue;
    throw new Error(`Unknown slice argument: ${argument}.`);
  }
}

function usage(): string {
  return [
    "Usage:",
    "  doc-xray scan <document.md|document.docx> [--json <report.json>] [--max-bytes <bytes>] [--fail-on-error]",
    "  doc-xray slice <document.md|document.docx> --block <block-id> [--expected-hash <sha256>] [--max-chars <count>] [--max-blocks <count>] [--resolve-references]",
    "  doc-xray handoff <document.md|document.docx>",
    "  doc-xray diff <before.json> <after.json> [--fail-on-regressed]"
  ].join("\n");
}

async function readReport(reportPath: string): Promise<ScanResult> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as ScanResult;
}

async function main(): Promise<void> {
  const [command, ...argumentsList] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (command === "scan") {
    const targetPath = argumentsList[0];
    if (!targetPath) throw new Error("scan requires <document.md>.");
    const maxBytesRaw = flagValue(argumentsList, "--max-bytes");
    const maxBytes = maxBytesRaw ? Number(maxBytesRaw) : undefined;
    if (maxBytesRaw && (!Number.isInteger(maxBytes) || (maxBytes ?? 0) <= 0)) {
      throw new Error("--max-bytes must be a positive integer.");
    }
    const result = await scanDocument(targetPath, { maxBytes });
    const output = `${JSON.stringify(result, null, 2)}\n`;
    const outputPath = flagValue(argumentsList, "--json");
    if (outputPath) {
      const resolved = path.resolve(outputPath);
      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, output, "utf8");
    } else {
      process.stdout.write(output);
    }
    if (argumentsList.includes("--fail-on-error") && result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "slice") {
    validateSliceArguments(argumentsList);
    const targetPath = argumentsList[0];
    const blockId = flagValue(argumentsList, "--block");
    if (!targetPath || !blockId) throw new Error("slice requires <document> --block <block-id>.");
    const maxCharsRaw = flagValue(argumentsList, "--max-chars");
    const maxChars = maxCharsRaw ? Number(maxCharsRaw) : undefined;
    if (maxCharsRaw && (!Number.isInteger(maxChars) || (maxChars ?? 0) <= 0)) {
      throw new Error("--max-chars must be a positive integer.");
    }
    const maxBlocksRaw = flagValue(argumentsList, "--max-blocks");
    const maxBlocks = maxBlocksRaw ? Number(maxBlocksRaw) : undefined;
    if (maxBlocksRaw && (!Number.isInteger(maxBlocks) || (maxBlocks ?? 0) <= 0)) {
      throw new Error("--max-blocks must be a positive integer.");
    }
    const result = await readDocumentSlice(targetPath, blockId, {
      ...(flagValue(argumentsList, "--expected-hash") ? { expectedTargetHash: flagValue(argumentsList, "--expected-hash") } : {}),
      ...(maxChars !== undefined ? { maxChars } : {}),
      ...(maxBlocks !== undefined ? { maxBlocks } : {}),
      resolveReferences: argumentsList.includes("--resolve-references")
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (command === "handoff") {
    const targetPath = argumentsList[0];
    if (!targetPath) throw new Error("handoff requires <document>.");
    const result = await createHumanHandoffPacket(targetPath);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === "READY_FOR_HUMAN") process.exitCode = 1;
    return;
  }
  if (command === "diff") {
    const beforePath = argumentsList[0];
    const afterPath = argumentsList[1];
    if (!beforePath || !afterPath) throw new Error("diff requires <before.json> <after.json>.");
    const result = diffScanResults(await readReport(beforePath), await readReport(afterPath));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (argumentsList.includes("--fail-on-regressed") && result.regressed.length > 0) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${usage()}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`DOC-X-RAY: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});

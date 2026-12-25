import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { OcrXrayRunner } from "./runner.js";
import { scanVisualTarget, type ScanOptions } from "./scanner.js";

export interface HealOptions { sidecar?: boolean; redactPii?: boolean; extensionRoot?: string; binaryPath?: string }
export interface ExportedVisualMarkdown { source: string; output: string }

function isContained(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function ensureContainedDirectory(outputRoot: string, realOutputRoot: string, targetDirectory: string): Promise<void> {
  const relative = path.relative(outputRoot, targetDirectory);
  if (!isContained(outputRoot, targetDirectory)) throw new Error(`Refusing to write outside the OCR output directory: ${targetDirectory}`);
  let current = outputRoot;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    await mkdir(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!isContained(realOutputRoot, await realpath(current))) {
      throw new Error(`Refusing to write outside the OCR output directory: ${targetDirectory}`);
    }
  }
}

async function writeFileAtomically(output: string, value: string): Promise<void> {
  const temporary = path.join(path.dirname(output), `.${path.basename(output)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, value, { encoding: "utf8", flag: "wx" });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readVisualMarkdown(target: string, workspaceRoot: string, options: ScanOptions = {}): Promise<string> {
  const snapshot = await scanVisualTarget(target, options, workspaceRoot);
  return snapshot.reports.map((report) => report.markdown).join("\n\n");
}

export async function exportVisualTargets(
  targets: string[],
  sourceRoot: string,
  outputRoot: string,
  options: ScanOptions = {},
  onProgress?: (completed: number, total: number, source: string) => void
): Promise<ExportedVisualMarkdown[]> {
  await mkdir(outputRoot, { recursive: true });
  const realOutputRoot = await realpath(outputRoot);
  const results: ExportedVisualMarkdown[] = [];
  for (const [index, source] of targets.entries()) {
    const relative = path.relative(sourceRoot, source);
    const safeRelative = relative.startsWith("..") || path.isAbsolute(relative) ? path.basename(source) : relative;
    const output = path.join(outputRoot, `${safeRelative}.ocr.md`);
    const outputDirectory = path.dirname(output);
    await ensureContainedDirectory(outputRoot, realOutputRoot, outputDirectory);
    const markdown = await readVisualMarkdown(source, sourceRoot, options);
    await writeFileAtomically(output, `${markdown}\n`);
    results.push({ source, output });
    onProgress?.(index + 1, targets.length, source);
  }
  return results;
}

export async function healVisualTarget(target: string, workspaceRoot: string, options: HealOptions = {}): Promise<Record<string, unknown>> {
  const snapshot = await scanVisualTarget(target, { binaryPath: options.binaryPath, extensionRoot: options.extensionRoot }, workspaceRoot);
  const result: Record<string, unknown> = { target, diagnostics: snapshot.scan.summary };
  if (options.sidecar !== false) {
    const sidecar = `${path.resolve(target)}.ocr.md`;
    await writeFile(sidecar, `${snapshot.reports.map((report) => report.markdown).join("\n\n")}\n`, "utf8");
    result.sidecar = sidecar;
  }
  let verificationTarget = path.resolve(target);
  if (options.redactPii !== false && snapshot.reports.some((report) => report.sensitive_matches.length > 0) && path.extname(target).toLowerCase() !== ".pdf") {
    const runner = new OcrXrayRunner({ binaryPath: options.binaryPath, extensionRoot: options.extensionRoot });
    const redaction = await runner.redact(verificationTarget, workspaceRoot);
    result.redaction = redaction;
    if (typeof redaction.output === "string") verificationTarget = redaction.output;
  }
  try {
    result.after = (await scanVisualTarget(verificationTarget, { binaryPath: options.binaryPath, extensionRoot: options.extensionRoot }, workspaceRoot)).scan;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (verificationTarget === path.resolve(target) || !message.includes("no text")) throw error;
    result.after = {
      status: "verified-no-ocr-text",
      targetPath: verificationTarget,
      reason: "The redaction copy contains no remaining OCR-readable text."
    };
  }
  result.verificationTarget = verificationTarget;
  return result;
}

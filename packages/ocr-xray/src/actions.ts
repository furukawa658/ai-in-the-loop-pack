import { writeFile } from "node:fs/promises";
import path from "node:path";
import { OcrXrayRunner } from "./runner.js";
import { scanVisualTarget, type ScanOptions } from "./scanner.js";

export interface HealOptions { sidecar?: boolean; redactPii?: boolean; extensionRoot?: string; binaryPath?: string }

export async function readVisualMarkdown(target: string, workspaceRoot: string, options: ScanOptions = {}): Promise<string> {
  const snapshot = await scanVisualTarget(target, options, workspaceRoot);
  return snapshot.reports.map((report) => report.markdown).join("\n\n");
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

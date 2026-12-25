import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { NativeScanReport } from "./types.js";

export interface RunnerOptions { binaryPath?: string; extensionRoot?: string }

export class OcrXrayRunner {
  private readonly options: RunnerOptions;

  constructor(options: RunnerOptions = {}) {
    this.options = options;
  }

  binaryPath(): string {
    if (this.options.binaryPath?.trim()) return this.options.binaryPath.trim();
    const extensionRoot = this.options.extensionRoot ?? process.env.OCR_XRAY_EXTENSION_ROOT ?? process.cwd();
    const binary = path.join(extensionRoot, "bin", "win32-x64", "ocr-xray.exe");
    if (!existsSync(binary)) throw new Error(`OCR-X-RAY Windows native binary was not found: ${binary}`);
    if (process.platform !== "win32") throw new Error("OCR-X-RAY 0.1 currently supports Windows x64 only.");
    return binary;
  }

  private run(args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(this.binaryPath(), args, { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true, signal }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(stdout);
      });
    });
  }

  async scan(target: string, workspaceRoot: string, pages?: string, signal?: AbortSignal): Promise<NativeScanReport[]> {
    const isPdf = path.extname(target).toLowerCase() === ".pdf";
    const args = isPdf
      ? ["scan-pdf", target, "--root", workspaceRoot]
      : ["scan", target, "--root", workspaceRoot];
    if (isPdf && pages?.trim()) args.push("--pages", pages.trim());
    const output = await this.run(args, workspaceRoot, signal);
    const parsed = JSON.parse(output) as NativeScanReport | NativeScanReport[];
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  async clipboard(outputPath: string, workspaceRoot: string): Promise<Record<string, unknown>> {
    return JSON.parse(await this.run(["clipboard", "--output", outputPath], workspaceRoot)) as Record<string, unknown>;
  }

  async glossary(workspaceRoot: string): Promise<{ updated_files: number; total_unique_terms: number }> {
    return JSON.parse(await this.run(["glossary", "--root", workspaceRoot], workspaceRoot)) as {
      updated_files: number;
      total_unique_terms: number;
    };
  }

  async redact(target: string, workspaceRoot: string): Promise<Record<string, unknown>> {
    return JSON.parse(await this.run(["redact", target, "--root", workspaceRoot], workspaceRoot)) as Record<string, unknown>;
  }
}

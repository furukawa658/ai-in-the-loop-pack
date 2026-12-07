import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { RustHealResult, RustScanOptions, RustScanReport } from "./model.js";

const execFileAsync = promisify(execFile);

export function resolveRustBinary(extensionRoot?: string, customPath?: string): string {
  if (customPath?.trim()) {
    if (!existsSync(customPath)) throw new Error(`rust-xray binary not found: ${customPath}`);
    return customPath;
  }
  const executable = process.platform === "win32" ? "rust-xray.exe" : "rust-xray";
  const root = extensionRoot ?? path.resolve(__dirname, "..");
  const candidates = [
    path.join(root, "bin", `${process.platform}-${process.arch}`, executable),
    path.join(root, "..", "..", "crates", "rust-xray", "target", "release", executable)
  ];
  const selected = candidates.find((candidate) => existsSync(candidate));
  if (!selected) throw new Error(`rust-xray native binary is unavailable for ${process.platform}-${process.arch}.`);
  return selected;
}

export class RustXrayAdapter {
  private readonly binaryPath: string;

  constructor(extensionRoot?: string, customPath?: string) {
    this.binaryPath = resolveRustBinary(extensionRoot, customPath);
  }

  getBinaryPath(): string {
    return this.binaryPath;
  }

  async scan(targetPath: string, options: RustScanOptions = {}): Promise<RustScanReport> {
    const args = ["scan", targetPath];
    if (options.addMissingDeps) args.push("--add-missing-deps");
    const report = JSON.parse(await this.execute(args)) as RustScanReport;
    if (options.rules?.length) {
      const allowed = new Set(options.rules);
      report.diagnostics = report.diagnostics.filter((diagnostic) => allowed.has(diagnostic.ruleId));
    }
    return report;
  }

  async heal(targetPath: string, options: RustScanOptions = {}): Promise<RustHealResult> {
    const args = ["heal", targetPath];
    if (options.rules?.length) args.push("--rules", options.rules.join(","));
    if (options.addMissingDeps) args.push("--add-missing-deps");
    return JSON.parse(await this.execute(args)) as RustHealResult;
  }

  private async execute(args: string[]): Promise<string> {
    try {
      const result = await execFileAsync(this.binaryPath, args, {
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true
      });
      return result.stdout;
    } catch (error: unknown) {
      const failed = error as { stdout?: string; stderr?: string; message?: string };
      if (failed.stdout?.trim().startsWith("{")) return failed.stdout;
      throw new Error(`rust-xray failed: ${failed.stderr?.trim() || failed.message || "unknown error"}`);
    }
  }
}

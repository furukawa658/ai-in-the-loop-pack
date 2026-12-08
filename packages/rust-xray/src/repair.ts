import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { RustXrayAdapter } from "./adapter.js";
import { normalizeRustReport } from "./scanner.js";
import type { RustScanOptions } from "./model.js";

export interface RustRepairResult {
  before: ScanResult;
  after: ScanResult;
  modified: boolean;
  actions: string[];
}

export async function repairRust(
  targetPath: string,
  options: RustScanOptions = {},
  extensionRoot?: string
): Promise<RustRepairResult> {
  const adapter = new RustXrayAdapter(extensionRoot, options.binaryPath);
  const beforeReport = await adapter.scan(targetPath, options);
  const before = await normalizeRustReport(targetPath, beforeReport);
  const result = await adapter.heal(targetPath, options);
  const after = await normalizeRustReport(targetPath, result.remainingReport);
  return {
    before,
    after,
    modified: result.filesModified > 0,
    actions: result.appliedRules
  };
}

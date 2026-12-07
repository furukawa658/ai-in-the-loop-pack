export type RustSeverity = "error" | "warning" | "info";

export interface RustTextEdit {
  file?: string;
  startOffset: number;
  endOffset: number;
  newText: string;
}

export interface RustFixSuggestion {
  description: string;
  edits: RustTextEdit[];
}

export interface RustDiagnostic {
  ruleId: string;
  severity: RustSeverity;
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  message: string;
  hint: string;
  fix?: RustFixSuggestion | null;
}

export interface RustScanReport {
  tool: string;
  version: string;
  filesScanned: number;
  diagnostics: RustDiagnostic[];
}

export interface RustHealResult {
  tool: string;
  filesModified: number;
  editsApplied: number;
  appliedRules: string[];
  remainingReport: RustScanReport;
}

export interface RustScanOptions {
  addMissingDeps?: boolean;
  rules?: string[];
  binaryPath?: string;
}

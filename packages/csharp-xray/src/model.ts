import type { EvidenceValue, XraySeverity } from "@ai-in-the-loop/xray-core";

export interface CsharpSourceEdit {
  start: number;
  end: number;
  replacement: string;
  description: string;
}

export interface CsharpRuleFinding {
  code: string;
  severity: XraySeverity;
  offset: number;
  endOffset?: number;
  message: string;
  evidence?: Record<string, EvidenceValue>;
  remediationHint?: string;
  edit?: CsharpSourceEdit;
  cwe?: string;
}

export interface CsharpScanOptions {
  maxBytes?: number;
  maxFiles?: number;
}

export interface CsharpMutationGuard {
  allowed: boolean;
  violations: string[];
  beforeErrors: number;
  afterErrors: number;
}

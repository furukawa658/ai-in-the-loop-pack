import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export type SheetRepairOperation = "convert_numeric_string" | "fill_formula_pattern";

export interface SheetRepairPlan {
  id: string;
  findingId: string;
  findingCode: string;
  operation: SheetRepairOperation;
  sheet: string;
  address: string;
  targetIds: string[];
  confidence: "medium" | "high";
  requiresApproval: true;
  apply: false;
  current: {
    value?: string;
    valueType?: string;
    formula?: string;
  };
  proposed: {
    value?: number | string;
    formulaPattern?: string;
  };
  rationale: string;
  risks: string[];
  verification: string;
}

export interface SheetRepairPlanResult {
  schemaVersion: "1.0.0";
  domain: "sheet-xray-repair-plan";
  status: "proposed" | "none" | "rejected";
  targetPath: string;
  targetHash: string;
  scanId: string;
  planCount: number;
  plans: SheetRepairPlan[];
  reason: string;
}

function evidenceString(finding: XrayAnomaly, name: string): string | undefined {
  const value = finding.evidence[name];
  return typeof value === "string" ? value : undefined;
}

function basePlan(finding: XrayAnomaly, report: ScanResult): Omit<SheetRepairPlan,
  "operation" | "confidence" | "current" | "proposed" | "rationale" | "risks" | "verification"> | undefined {
  const unit = report.units.find((candidate) => candidate.index === finding.unitIndex);
  const address = evidenceString(finding, "address");
  if (!unit || !address) return undefined;
  return {
    id: `repair-${finding.id}`,
    findingId: finding.id,
    findingCode: finding.code,
    sheet: unit.name,
    address,
    targetIds: [...finding.targetIds],
    requiresApproval: true,
    apply: false
  };
}

function numericStringPlan(finding: XrayAnomaly, report: ScanResult): SheetRepairPlan | undefined {
  const base = basePlan(finding, report);
  const value = evidenceString(finding, "value");
  if (!base || value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())) return undefined;
  const hasLeadingZero = /^[+-]?0\d/.test(value.trim());
  return {
    ...base,
    operation: "convert_numeric_string",
    confidence: hasLeadingZero ? "medium" : "high",
    current: { value, valueType: evidenceString(finding, "valueType") },
    proposed: { value: parsed },
    rationale: "The value participates in an aggregate formula but is currently stored as text.",
    risks: hasLeadingZero
      ? ["Leading zeros may carry identifier semantics and will be lost as a numeric value."]
      : ["Changing storage type can affect formatting, lookup behavior, and exact-value comparison."],
    verification: "Rescan the output and confirm NUMERIC_AS_STRING is resolved and aggregate results remain unchanged."
  };
}

function formulaPatternPlan(finding: XrayAnomaly, report: ScanResult): SheetRepairPlan | undefined {
  const base = basePlan(finding, report);
  const pattern = evidenceString(finding, "dominantPattern");
  if (!base || !pattern) return undefined;
  return {
    ...base,
    operation: "fill_formula_pattern",
    confidence: "medium",
    current: { value: evidenceString(finding, "value") },
    proposed: { formulaPattern: pattern },
    rationale: "The cell breaks the dominant R1C1 formula pattern in the adjacent column run.",
    risks: [
      "The adjacent pattern may be accidental rather than the intended business rule.",
      "A hardcoded value may deliberately override the formula."
    ],
    verification: "Confirm the intended rule, regenerate the formula in A1 notation, and rescan for pattern consistency and formula errors."
  };
}

export async function planRepairs(targetPath: string, report: ScanResult): Promise<SheetRepairPlanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  if (report.targetHash !== targetHash) {
    return {
      schemaVersion: "1.0.0",
      domain: "sheet-xray-repair-plan",
      status: "rejected",
      targetPath: resolvedPath,
      targetHash,
      scanId: report.scanId,
      planCount: 0,
      plans: [],
      reason: "The scan report is stale and does not match the target workbook."
    };
  }
  const plans = report.anomalies.flatMap((finding) => {
    const plan = finding.code === "NUMERIC_AS_STRING"
      ? numericStringPlan(finding, report)
      : finding.code === "FORMULA_PATTERN_INCONSISTENCY"
        ? formulaPatternPlan(finding, report)
        : undefined;
    return plan ? [plan] : [];
  });
  return {
    schemaVersion: "1.0.0",
    domain: "sheet-xray-repair-plan",
    status: plans.length > 0 ? "proposed" : "none",
    targetPath: resolvedPath,
    targetHash,
    scanId: report.scanId,
    planCount: plans.length,
    plans,
    reason: plans.length > 0
      ? "Read-only repair candidates are ready for explicit review and regeneration."
      : "No supported repair candidates were found."
  };
}

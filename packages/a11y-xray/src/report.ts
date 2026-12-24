import { createHash } from "node:crypto";
import type { DiffResult, ScanResult, SourceLocation, XrayAnomaly, XrayReview } from "@ai-in-the-loop/xray-core";
import type { AuditOutput, RawFinding } from "./page.js";

export type A11yMode = "static" | "rendered";

export interface A11yReport extends ScanResult {
  mode: A11yMode;
  profile: string;
  boundaries: string[];
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function review(finding: RawFinding): XrayReview {
  if (finding.kind === "incomplete") return { disposition: "human_review", reason: "The engine could not decide this check." };
  if (finding.code === "A11Y-AXE-meta-viewport") return { disposition: "automatic", reason: "a11yx_repair can remove the zoom restriction." };
  return { disposition: "ai_review", reason: "The fix depends on intent; rewrite the source and rescan." };
}

export function buildReport(input: {
  mode: A11yMode;
  profile: string;
  targetPath: string;
  targetHash: string;
  audit: AuditOutput;
  boundaries: string[];
  locate?: (selector: string) => SourceLocation | undefined;
}): A11yReport {
  const seen = new Map<string, number>();
  const anomalies: XrayAnomaly[] = input.audit.findings.map((finding) => {
    const key = `${finding.code}@${finding.selector}`;
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    const anomaly: XrayAnomaly = {
      id: occurrence === 1 ? key : `${key}#${occurrence}`,
      code: finding.code,
      severity: finding.severity,
      unitIndex: 0,
      targetIds: [finding.selector],
      message: finding.message,
      evidence: {
        kind: finding.kind,
        html: finding.html,
        element: finding.element,
        ...(finding.detail ? { target: finding.detail } : {}),
        ...(finding.wcag?.length ? { wcag: finding.wcag } : {}),
        ...(finding.helpUrl ? { helpUrl: finding.helpUrl } : {})
      },
      review: review(finding)
    };
    if (finding.help) anomaly.remediationHint = finding.help;
    const location = input.locate?.(finding.selector);
    if (location) anomaly.location = location;
    return anomaly;
  });
  const count = (severity: XrayAnomaly["severity"]): number => anomalies.filter((item) => item.severity === severity).length;
  return {
    schemaVersion: "1.0.0",
    scanId: `a11y-${sha256(`${input.targetHash}:${input.profile}`).slice(0, 16)}`,
    domain: "a11y",
    provider: "a11y-xray",
    mode: input.mode,
    profile: `${input.profile};axe=${input.audit.engineVersion}`,
    targetPath: input.targetPath,
    targetHash: input.targetHash,
    scannedAt: new Date().toISOString(),
    summary: { targetCount: input.audit.elementCount, errorCount: count("error"), warningCount: count("warning"), infoCount: count("info") },
    units: [],
    anomalies,
    boundaries: [
      "Automated checks do not establish WCAG conformance.",
      "Keyboard operation order, meaning of alternative text, and screen reader output need manual review.",
      "Iframe contents are not evaluated.",
      ...input.boundaries
    ]
  };
}

export function diffReports(base: A11yReport, target: A11yReport): DiffResult {
  for (const report of [base, target]) {
    if (report?.provider !== "a11y-xray" || !Array.isArray(report.anomalies)) throw new Error("A11YX_REPORT_INVALID: both inputs must be A11Y-X-RAY reports.");
  }
  if (base.mode !== target.mode || base.profile !== target.profile) {
    throw new Error(`A11YX_PROFILE_MISMATCH: cannot diff ${base.mode} (${base.profile}) with ${target.mode} (${target.profile}).`);
  }

  // Selectors shift when siblings are edited, so match the element itself before falling back to its position.
  const rule = (item: XrayAnomaly): unknown[] => [item.code, item.evidence.kind, item.evidence.target];
  const passes = [
    (item: XrayAnomaly) => [...rule(item), item.evidence.element, item.targetIds],
    (item: XrayAnomaly) => [...rule(item), item.evidence.element],
    (item: XrayAnomaly) => [...rule(item), item.targetIds]
  ];
  let resolved = [...base.anomalies];
  let regressed = [...target.anomalies];
  const persisted: XrayAnomaly[] = [];
  for (const key of passes) {
    const open = new Map<string, XrayAnomaly[]>();
    for (const item of resolved) {
      const id = JSON.stringify(key(item));
      open.set(id, [...(open.get(id) ?? []), item]);
    }
    const matched = new Set<XrayAnomaly>();
    regressed = regressed.filter((item) => {
      const previous = open.get(JSON.stringify(key(item)))?.shift();
      if (!previous) return true;
      matched.add(previous);
      persisted.push(item);
      return false;
    });
    resolved = resolved.filter((item) => !matched.has(item));
  }
  const rollbackRecommended = target.summary.errorCount > base.summary.errorCount || regressed.some((item) => item.severity === "error");
  return {
    schemaVersion: "1.0.0",
    baseScanId: base.scanId,
    targetScanId: target.scanId,
    resolved,
    persisted,
    regressed,
    rollbackRecommended,
    reason: rollbackRecommended ? "Target scan introduced a rollback-triggering regression." : "No rollback-triggering regression was detected."
  };
}

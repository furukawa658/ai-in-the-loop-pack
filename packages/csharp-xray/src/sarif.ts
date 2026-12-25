import path from "node:path";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

const severity: Record<XrayAnomaly["severity"], string> = {
  error: "error",
  warning: "warning",
  info: "note"
};

export interface SarifLog {
  version: "2.1.0";
  $schema: string;
  runs: Array<{
    tool: { driver: { name: string; version: string; informationUri: string; rules: unknown[] } };
    results: unknown[];
  }>;
}

export function toSarif(scan: ScanResult, version = "0.2.0"): SarifLog {
  const codes = [...new Set(scan.anomalies.map((anomaly) => anomaly.code))];
  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [{
      tool: {
        driver: {
          name: "CSHARP-X-RAY",
          version,
          informationUri: "https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer",
          rules: codes.map((code) => ({ id: code, name: code, shortDescription: { text: code } }))
        }
      },
      results: scan.anomalies.map((anomaly) => {
        const unit = scan.units[anomaly.unitIndex];
        const artifact = unit?.name ?? anomaly.targetIds[0] ?? "unknown.cs";
        return {
          ruleId: anomaly.code,
          level: severity[anomaly.severity],
          message: { text: anomaly.message },
          locations: [{ physicalLocation: {
            artifactLocation: { uri: artifact.split(path.sep).join("/") },
            region: {
              startLine: anomaly.location?.line ?? 1,
              startColumn: anomaly.location?.column ?? 1,
              endLine: anomaly.location?.endLine ?? anomaly.location?.line ?? 1,
              endColumn: Math.max(anomaly.location?.column ?? 1, anomaly.location?.endColumn ?? (anomaly.location?.column ?? 1) + 1)
            }
          } }],
          properties: {
            remediation: anomaly.remediationHint,
            cwe: anomaly.cwe,
            evidence: anomaly.evidence
          }
        };
      })
    }]
  };
}

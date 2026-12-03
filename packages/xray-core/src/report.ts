import type { ScanResult } from "./types.js";

export function renderScanMarkdown(result: ScanResult): string {
  const lines = [
    `# ${result.domain.toUpperCase()} Scan Report`,
    "",
    `- Target: \`${result.targetPath}\``,
    `- Scan ID: \`${result.scanId}\``,
    `- Hash: \`${result.targetHash}\``,
    `- Errors: ${result.summary.errorCount}`,
    `- Warnings: ${result.summary.warningCount}`,
    `- Information: ${result.summary.infoCount}`,
    `- Units: ${result.summary.targetCount}`,
    "",
    "## Constraints for Remediation",
    "",
    "- Preserve existing workflow behavior.",
    "- Apply the smallest safe change.",
    "- Follow least privilege and do not broaden access.",
    "- Keep the source workflow unchanged until the user explicitly applies a fix.",
    "",
    "## Anomalies",
    ""
  ];

  if (result.anomalies.length === 0) {
    lines.push("No anomalies detected.");
  } else {
    for (const anomaly of result.anomalies) {
      const location = anomaly.location ? `, location: ${anomaly.location.line}:${anomaly.location.column}` : "";
      lines.push(
        `- **[${anomaly.severity.toUpperCase()}] \`${anomaly.code}\`** `
        + `(unit ${anomaly.unitIndex}${location}, targets: ${anomaly.targetIds.join(", ") || "none"}): ${anomaly.message}`
      );
      if (anomaly.remediationHint) lines.push(`  - Remediation: ${anomaly.remediationHint}`);
      if (anomaly.remediation?.exampleSnippet) lines.push(`  - Example: \`${anomaly.remediation.exampleSnippet.replaceAll("\n", " ")}\``);
      if (anomaly.cwe) lines.push(`  - CWE: ${anomaly.cwe}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

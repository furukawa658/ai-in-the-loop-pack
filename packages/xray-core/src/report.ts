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
    `- Units: ${result.summary.targetCount}`,
    "",
    "## Anomalies",
    ""
  ];

  if (result.anomalies.length === 0) {
    lines.push("No anomalies detected.");
  } else {
    for (const anomaly of result.anomalies) {
      lines.push(
        `- **[${anomaly.severity.toUpperCase()}] \`${anomaly.code}\`** `
        + `(unit ${anomaly.unitIndex}, targets: ${anomaly.targetIds.join(", ") || "none"}): ${anomaly.message}`
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

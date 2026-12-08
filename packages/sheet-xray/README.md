[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![SHEET-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/readme/sheet-xray-demo.gif)

SHEET-X-RAY exposes spreadsheet references, formulas, merges, and layout risks.

# SHEET-X-RAY

**For AI agents.**

An AI-agent MCP scanner for deterministic `.xlsx` and `.csv` formula, reference, merge, visibility, and clipping evidence.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.sheet-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching SHEET-X-RAY MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent receives workbook, sheet, cell, formula, reference, and anomaly identities without recalculating formulas or modifying the workbook. It compares saved reports to classify resolved, persisted, and regressed findings. Static rendering estimates remain limitations, not evidence for pixel-exact Excel output.

## Agent Capabilities

- Detect formula error tokens, missing sheet references, and statically detectable circular references.
- Detect collisions in merged ranges and estimated clipping from column metadata.
- Optionally include hidden worksheets and support CSV delimiter overrides.
- Scan one file or a workspace and compare saved JSON reports without mutating spreadsheet data.

## Agent Inputs and Outputs

- Input: `.xlsx`, `.csv`.
- Tools: `sheetx_scan`, `sheetx_scan_workspace`, and `sheetx_diff_scans`.
- Output: structured findings with IDs, source locations, severity, evidence, repair eligibility, and stop conditions.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

CLI subcommands and repair inputs are extension-specific. The MCP tools listed above are the authoritative agent interface.

## Safety Boundary

- Scanning and static analysis stay local.
- Read-only scans do not mutate the source artifact.
- A repair-capable tool applies only its explicit deterministic policy.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Regeneration belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.

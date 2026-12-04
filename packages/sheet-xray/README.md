[![Version](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.sheet-xray?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.sheet-xray)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Publish](https://github.com/furukawa658/ai-in-the-loop-pack/actions/workflows/publish-sheet-xray.yml/badge.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/actions/workflows/publish-sheet-xray.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# SHEET-X-RAY

VS Code users, AI agents, and CI jobs need to inspect `.xlsx` and `.csv` formulas, references, merged ranges, and layout metadata before a spreadsheet reaches downstream review.

SHEET-X-RAY performs read-only scans and returns stable workbook evidence through VS Code Problems, CLI, and MCP so findings can be compared before and after changes.

## Quick Start

1. Install it: `ext install ShunsukeF.sheet-xray`.
2. Open an `.xlsx` or `.csv` file in VS Code.
3. Run **SHEET-X-RAY: Scan Active Spreadsheet**, review **Problems**, and save or compare the structured report.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

![Illustrative VS Code Problems view generated from SHEET-X-RAY findings](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/demo-problems.png)

## Why SHEET-X-RAY?

Spreadsheets combine binary packaging, XML, formulas, merged ranges, and display metadata. Silent defects can break downstream data pipelines or give an AI agent incomplete evidence. SHEET-X-RAY inspects that structure locally without opening Excel or executing macros.

- **Guardrail for AI agents:** expose deterministic workbook, sheet, cell, formula, reference, and anomaly identities to Copilot, Claude, Cursor, Cline, or another MCP client.
- **Native VS Code diagnostics:** scan active files, scan the workspace, or automatically rescan saved XLSX and CSV files.
- **Regression checks for PRs and CI:** save structured JSON scans and compare before/after reports with `sheetx_diff_scans` or the CLI `diff` command.
- **Native XLSX processing:** Rust/WASM handles ZIP and XML traversal while the VS Code, CLI, MCP, CSV, and report contracts remain TypeScript.

## Measured Performance

SHEET-X-RAY 0.2.0 uses the same fixture and report contract as 0.1.3. On Windows 11 with Intel Core Ultra 5 235U and 30 measured runs, the 10,000-row XLSX median scan time decreased from 467.241 ms to 121.828 ms, a 73.9% reduction and 3.84x speedup. p95 decreased from 591.814 ms to 138.598 ms, and peak RSS decreased from 342,448 KB to 278,864 KB, an 18.6% reduction.

The 1,000-row case decreased from 42.789 ms to 13.782 ms, a 67.8% reduction. The optimized WASM module is 154,488 bytes. The final 0.2.0 VSIX is 438,595 bytes, 51,526 bytes or 10.5% smaller than 0.1.3 despite bundling the WASM core. Reproduce the comparison with `npm run benchmark:native --workspace sheet-xray`; full conditions and limits are recorded in [the feasibility report](../../docs/xlsx-native-feasibility.md).

## Use Cases

1. Validate a workbook before providing it to an AI agent.
2. Review formula and layout regressions in pull requests or delivery checks.
3. Rescan an AI-edited spreadsheet and confirm that existing findings were resolved without changing the source file.

## What It Detects

| Category | Checks |
| --- | --- |
| Formula integrity | Error tokens including `#REF!`, `#VALUE!`, `#DIV/0!`, and `#N/A`; missing sheet references; statically detectable circular references |
| Layout and merging | Content collisions inside merged cell ranges |
| Visibility and clipping | Estimated text clipping from column metadata; hidden XLSX worksheets when included |

## VS Code Commands

Open the Command Palette and run:

- `SHEET-X-RAY: Scan Active Spreadsheet`
- `SHEET-X-RAY: Scan Workspace`
- `SHEET-X-RAY: Copy AI Report`
- `SHEET-X-RAY: Save AI Report`

Findings appear in VS Code **Problems**. `sheetXray.autoScanOnSave` is enabled by default; `sheetXray.includeHidden` and `sheetXray.csvDelimiter` control scan behavior.

## MCP Integration

Installing the extension contributes a local stdio MCP server to compatible VS Code clients. It exposes:

- `sheetx_scan`: scan one XLSX or CSV file.
- `sheetx_scan_workspace`: discover and scan spreadsheets below a workspace root.
- `sheetx_diff_scans`: compare two saved SHEET-X-RAY reports.

A standalone MCP client can launch the bundled server from the extension or build directory:

```json
{
  "mcpServers": {
    "sheet-xray": {
      "command": "node",
      "args": ["C:\\path\\to\\sheet-xray\\dist\\mcp.cjs"]
    }
  }
}
```

Replace the `args` path with the absolute path to `dist/mcp.cjs` in your extension installation or cloned repository.

![Illustrative MCP result generated from SHEET-X-RAY output](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/demo-mcp.png)

## Example Finding

The scanner returns its normalized units and anomalies together. This excerpt comes from an actual scan fixture:

```json
{
  "summary": {
    "targetCount": 2,
    "errorCount": 4,
    "warningCount": 1
  },
  "anomalies": [
    {
      "code": "FORMULA_ERROR",
      "severity": "error",
      "targetIds": ["s1-cC1"],
      "message": "Data!C1 contains #REF!.",
      "evidence": {
        "address": "C1",
        "formula": "Missing!A1",
        "errorCode": "#REF!"
      }
    }
  ]
}
```

## CLI

From a built repository checkout or packaged server directory:

```powershell
node dist/cli.cjs scan .\book.xlsx --include-hidden
node dist/cli.cjs scan .\data.csv --delimiter ","
node dist/cli.cjs diff .\before.json .\after.json
```

## Safety and Limitations

- Scanning is read-only. It does not modify values or styles, recalculate formulas, resolve external connections, open macros, or upload source data.
- XLSX and CSV parsing runs locally. No telemetry is sent by the scanner.
- Text clipping is a static estimate based on character width and column metadata. SHEET-X-RAY does not claim pixel-exact Excel rendering parity.
- Statically detectable formula defects are reported from the stored workbook structure; SHEET-X-RAY is not an Excel calculation engine.

## AI-IN-THE-LOOP PACK

SHEET-X-RAY is part of [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack), with companion scanners for presentations, documents, and CI workflows.

Report a defect or request a feature in [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues).

## License

[Apache License 2.0](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

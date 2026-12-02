# SHEET-X-RAY

[Japanese version](README.ja.md)

SHEET-X-RAY is a read-only scanner for `.xlsx` and CSV artifacts. It returns stable workbook, sheet, row, and cell identities with structured formula and layout findings through a CLI and stdio MCP server.

## Detects

- Formula error tokens such as `#REF!`, `#VALUE!`, `#DIV/0!`, and `#N/A`.
- Missing sheet references from formulas.
- Statically detectable circular references.
- Content collisions inside merged ranges.
- Estimated cell text clipping from configured column widths.
- Hidden worksheets in XLSX files when requested.

## VS Code Commands

- `SHEET-X-RAY: Scan Active Spreadsheet`
- `SHEET-X-RAY: Scan Workspace`
- `SHEET-X-RAY: Copy AI Report`
- `SHEET-X-RAY: Save AI Report`

Scan findings appear in VS Code Problems. The extension can scan saved XLSX and CSV changes automatically, discover its local stdio MCP server, and include or exclude hidden worksheets through settings.

## CLI

```powershell
node dist/cli.cjs scan .\book.xlsx --include-hidden
node dist/cli.cjs scan .\data.csv --delimiter ","
node dist/cli.cjs diff .\before.json .\after.json
```

MCP tools:

- `sheetx_scan`
- `sheetx_scan_workspace`
- `sheetx_diff_scans`

## Safety

Scanning does not modify the source file, recalculate formulas, resolve external connections, open macros, or change values and styles. CSV parsing is local and accepts an explicit delimiter override.

Text clipping is an estimate based on character width and column metadata. SHEET-X-RAY does not claim Excel rendering parity.

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0.

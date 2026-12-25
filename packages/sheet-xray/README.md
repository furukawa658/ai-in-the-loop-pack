[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![SHEET-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/sheet-xray/media/readme/sheet-xray-demo.gif)

SHEET-X-RAY scans, maps, and safely patches spreadsheet artifacts for AI agents.

# SHEET-X-RAY

**For AI-generated spreadsheets and legacy workbook analysis.**

An AI-agent MCP tool for deterministic `.xlsx` and `.csv` quality checks, token-bounded workbook maps, and explicit layout patches.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.sheet-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Map a workbook before reading cell data, run `sheetx_impact` on the cell, range, or column you are about to change, and scan after generation.
4. Review `sheetx_plan` candidates without mutating the workbook, then use `sheetx_patch` only in preview or with an explicit output path.
5. Rescan the patched artifact and compare reports before accepting the change.

Example:

> Map the workbook structure first. Generate or edit the target, run `sheetx_scan`, preview `sheetx_patch`, apply only to a new output file, rescan, and stop if the reports regress.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent receives workbook, sheet, cell, formula, reference, and anomaly identities without recalculating formulas or modifying the workbook. It compares saved reports to classify resolved, persisted, and regressed findings. Static rendering estimates remain limitations, not evidence for pixel-exact Excel output.

## Agent Capabilities

- Detect formula errors, missing references, circular references, merge collisions, and estimated clipping.
- Expand Excel shared formulas for accurate scan, trace, and formula-pattern analysis.
- Resolve unquoted Japanese worksheet references without treating valid sheet names as cycles or missing references.
- Decode UTF-8, UTF-16, and Shift_JIS CSV input for Japanese workbook workflows.
- Account for wrap, shrink-to-fit, merged ranges, hidden columns, and adjacent-cell overflow before reporting clipping.
- Return `recommendedColumnWidth` for clipping findings and detect numeric values stored as text.
- Detect dominant formula-pattern breaks caused by adjacent hardcoded values.
- Compress an existing workbook into ranges, headers, formula patterns, merged ranges, named ranges, hidden-sheet dependencies, macros, and external-link evidence.
- Trace bounded precedent, dependent, named-range, cross-sheet, cycle, and unresolved-reference relationships from a target cell.
- Before a cell, range, or column is edited, list the downstream formulas and print areas it reaches, including whole-column references such as `SUM(B:B)`.
- Separate cells that take the edit as-is from cells that need an Excel recalculation, and flag volatile and `INDIRECT`/`OFFSET` formulas that static analysis cannot decide.
- Draw cell and cross-sheet formula references as a Mermaid flowchart keyed by stable cell IDs.
- Return read-only repair candidates for numeric text and dominant-formula breaks, with rationale, risks, and verification requirements.
- Preview or apply deterministic column-width, print-fit, and freeze-header changes to a separate output file.
- Scan one file or a workspace and compare saved JSON reports without mutating source spreadsheet data.
- Return the highest-priority findings within 48 KB and save every finding to a local JSON report.

## Agent Inputs and Outputs

- Input: `.xlsx`, `.csv`.
- Tools: `sheetx_scan`, `sheetx_scan_workspace`, `sheetx_map`, `sheetx_trace`, `sheetx_impact`, `sheetx_plan`, `sheetx_patch`, and `sheetx_diff_scans`.
- Scan output: prioritized findings with IDs, source locations, severity, structured evidence, and remediation hints. The `reportPath` JSON contains every finding without the per-cell dump.
- Map output: a token-bounded structural summary, not a full-cell dump.
- Trace output: bounded precedent/dependent nodes, formula edges, cycles, and unresolved references. `includeDiagram` adds a Mermaid flowchart.
- Impact output: downstream formula cells with stable IDs, `calculation.withoutCalculation` and `calculation.requiresExcelRecalculation` ranges with reasons, affected print areas, and a Mermaid flowchart. Formulas are not evaluated, so cached values of recalculation-required cells are stale.
- Plan output: read-only repair candidates. It never applies cell or formula changes.
- Patch output: a preview or applied result with target hash, output hash, and exact change list.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs map <target>
node dist/cli.cjs trace <target> <sheet> <address> --direction both --include-hidden
node dist/cli.cjs impact <target> <sheet> <cell|range|column> --include-hidden
node dist/cli.cjs scan <target>
node dist/cli.cjs plan <target> --include-hidden
node dist/cli.cjs patch <target> --auto-fit-columns --fit-page-width --freeze-header
node dist/cli.cjs patch <target> --auto-fit-columns --apply --output <patched.xlsx>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

CLI subcommands and repair inputs are extension-specific. The MCP tools listed above are the authoritative agent interface.

## Safety Boundary

- Mapping, scanning, and patching stay local and do not call external services.
- `sheetx_patch` is preview-only unless `apply` is explicit and an output path is provided.
- Patching changes only worksheet column definitions, print-fit settings, and freeze-pane view XML.
- `sheetx_trace` is bounded by direction, depth, and node count. Excluded hidden sheets and external workbooks are reported as unresolved rather than silently followed.
- `sheetx_impact` is read-only and never recalculates. External data connections, macros, and Excel-compatible formula evaluation are out of scope; `limits` in the result states what was not traced.
- `sheetx_plan` is read-only. It returns reviewable candidates but never changes cell values or formulas.
- Cell values, formulas, styles, VBA, and workbook relationships are not rewritten by `sheetx_patch`.
- Stale scan hashes, unsupported structures, ambiguous intent, or missing worksheet parts reject mutation.
- Regeneration belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

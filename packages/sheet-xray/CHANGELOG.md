# Changelog

## 0.5.0 - 2026-12-25

- Added read-only `sheetx_impact` and CLI `impact`: downstream formulas and print areas reached by a cell, range, or column edit, before the workbook is saved.
- Separated direct edits from cells that need an Excel recalculation, with reasons for dependent, volatile, and `INDIRECT`/`OFFSET` formulas.
- Added Mermaid flowcharts keyed by stable cell IDs to `sheetx_impact` and, with `includeDiagram`, to `sheetx_trace`.
- Followed whole-column, whole-row, and oversized range references when tracing dependents; they were previously skipped.
- Added print areas to `sheetx_map` and a stable `cellId` to every trace node, including empty referenced cells.

## 0.4.2 - 2026-12-25

- Updated Marketplace discovery metadata and README acquisition guidance.

## 0.4.1 - 2026-12-24

- Expanded Excel shared formulas before scan, trace, and formula-pattern analysis.
- Fixed unquoted Japanese worksheet references and removed valid cross-sheet cycle false positives.
- Added UTF-8, UTF-16, and Shift_JIS CSV decoding.
- Reduced clipping false positives by accounting for wrap, shrink-to-fit, merged ranges, hidden columns, overflow, and number formatting.
- Limited MCP scan responses to 48 KB while preserving every finding in a local JSON report.
- Updated the Marketplace display name, description, and Excel/日本語 search keywords.

## 0.4.0 - 2026-12-21

- Added bounded `sheetx_trace` and CLI `trace` for precedent, dependent, cross-sheet, named-range, cycle, and unresolved-reference analysis.
- Added read-only `sheetx_plan` and CLI `plan` for numeric-as-text and dominant-formula-pattern repair candidates with risks and verification requirements.
- Added depth and node limits, explicit hidden-sheet behavior, external-workbook reporting, and no-mutation guarantees for trace and plan operations.
- Expanded MCP/CLI transport, package-content, and fixture coverage for same-sheet, cross-sheet, named-range, cycle, and repair-plan behavior.

## 0.3.0 - 2026-12-21

- Added `sheetx_map` and CLI `map` for token-bounded workbook structure and R1C1 formula-pattern summaries.
- Added preview-first `sheetx_patch` and CLI `patch` for deterministic column-width, page-fit, and header-freeze changes.
- Added clipping evidence with `recommendedColumnWidth` and a non-shrinking remediation hint.
- Added numeric-as-string and adjacent formula-pattern inconsistency findings.
- Added stale-hash rejection and tests proving patch operations preserve `sheetData`, formulas, and unrelated ZIP entries.
- Added MCP, CLI, English, and Japanese guidance for generated-spreadsheet quality gates and legacy workbook analysis.

## 0.2.2 - 2026-12-07

- Added a feature spotlight GIF to the Marketplace README first view.

## 0.2.1 - 2026-12-07

- Reframed the Marketplace README and package metadata around AI-agent MCP use, and synchronized the MCP server version with the package version.

## 0.2.0 - 2026-12-04

- Replaced TypeScript ZIP/XML traversal for XLSX scans with the packaged Rust/WASM scanner while preserving the existing VS Code, CLI, MCP, CSV, and report contracts.
- Preserved normalized output for the existing fixture and generated 10, 1,000, and 10,000-row fixtures across 30 measured runs.
- Reduced 10,000-row median scan time from 467.241 ms to 121.828 ms, a 73.9% reduction and 3.84x speedup.
- Reduced 10,000-row p95 scan time from 591.814 ms to 138.598 ms, a 76.6% reduction.
- Reduced 10,000-row peak RSS from 342,448 KB to 278,864 KB, an 18.6% reduction.
- Produced a 154,488-byte optimized WASM artifact and removed `fast-xml-parser` from the SHEET-X-RAY dependency set.
- Reduced the final compressed VSIX from 490,121 bytes in 0.1.3 to 438,595 bytes in 0.2.0, a 51,526-byte or 10.5% reduction even after bundling WASM.
- Rejected Go/WASM for this path because an empty stripped probe is already 1,854,653 bytes.

Measurement conditions and the reproduction command are documented in [the XLSX native feasibility report](../../docs/xlsx-native-feasibility.md): `npm run benchmark:native --workspace sheet-xray`.

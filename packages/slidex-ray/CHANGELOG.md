# Changelog

## 0.9.0 - 2026-12-25

- Brand extraction from a PPTX (`init --from`) now writes only values that are declared by the theme or slide master and consistent with the slides. It no longer fills fonts, colors, or sizes with defaults.
- Added a `<config>.evidence.json` report with the reason, slide, and shape ID for every candidate, and marks ambiguous candidates for human review.
- Added `layout.safeMargin` to `slidex.config.json`; scans and safe-margin repairs use it.
- Replaced the in-place safe-margin preview with `Compare Finding Repair (Before / After)`: the repair is applied to a copy under `.slidex/preview/`, and the panel shows the target area, nearby finding changes, and both file hashes.
- Shapes placed exactly on a safe margin are no longer reported because of floating-point error.
- Theme font references are no longer reported as `FONT_FAMILY_NOT_ALLOWED`.

## 0.8.1 - 2026-12-25

- Updated Marketplace discovery metadata and README acquisition guidance.

## 0.8.0 - 2026-12-24

- Added a `.pptx` Explorer context-menu scan command that opens VS Code Problems with rule-level findings and existing Quick Fix support, including remote-workspace URIs.
- Added a copyable GitHub Actions audit template with changed-deck and config-driven rescanning, Job Summary output, report artifacts, explicit scan-failure reporting, and a failing gate.
- Reworked English and Japanese Marketplace onboarding around installation, first scan, the Problems view, and an agent prompt that can be used immediately.
- Updated Marketplace descriptions and discovery keywords for Copilot, Claude, Cursor, Cline, presentation linting, and slide-deck workflows.

## 0.7.0 - 2026-12-16

- Added project brand governance through auto-discovered `slidex.config.json`, schema validation, stable `configHash` metadata, font and CIE76 palette checks, and config-aware diff rejection.
- Added CJK-aware overflow `textBudget` evidence and unresolved placeholder detection (`SLD-DLV-004`) with profile-specific severity.
- Added style-preserving `replace_text` and script-aware `replace_font_family` bounded patches with stale hash/font rejection, grouped-shape blocking, rescan, and rollback coverage.
- Added `slidex init` plus the VS Code `SLIDEX-RAY: Initialize Brand Config (slidex.config.json)` command with built-in presets and approved-deck brand extraction.
- Expanded the MCP playbook into deterministic and agent-rewrite repair lanes and exposed `textHash` only through affected-shape drill-down.

## 0.6.0 - 2026-12-11

- Added presentation, plan, and partial quality profiles across CLI, MCP, VS Code settings, scan reports, repair rescans, and diff validation.
- Reduced false positives for empty shapes, accent bars, placeholders, off-slide titles, connectors, and intentional containment.
- Added deterministic typography, alignment, spacing, shape-effect, PowerPoint table, chart, delivery-readiness, page-reference, legend, and terminology checks.
- Added local PNG visual checks for palette distribution, contrast, and color-distinction risk without external upload or new runtime dependencies.
- Expanded bounded repair planning and application to fonts, shape effects, chart parts, and real PowerPoint tables with operation/anomaly target validation and rollback.
- Added CLI and MCP visual scan surfaces plus VSIX smoke coverage for the expanded report and repair contracts.

## 0.5.0 - 2026-12-08

- Made MCP output token-lean: `slidex_scan` returns counts and compact findings by default (76.8% smaller on the 3-slide fixture), with `detail` (summary/anomalies/full) and `maxAnomalies`; MCP JSON is compact.
- Every scan is saved to `reportPath` so follow-up tools take paths instead of pasted reports. `slidex_scan_workspace` returns one summary row per deck.
- Added `slidex_get_shapes` (per-slide drill-down) and `slidex_plan_patch` (safe-margin patch drafting).
- `slidex_apply_patch` and `slidex_heal` accept inline `patches` and return a compact verification, a diff and `applyResultPath` for `slidex_rollback`.
- Added usage instructions to the MCP initialize response.
- Breaking for MCP clients: `slidex_scan` no longer returns the full report unless `detail=full`.

## 0.4.2 - 2026-12-07

- Added a feature spotlight GIF to the Marketplace README first view.

## 0.4.1 - 2026-12-07

- Reframed the Marketplace README and package metadata around AI-agent MCP use, and synchronized the MCP server version with the package version.

## 0.4.0 - 2026-12-05

- Replaced read-only PPTX ZIP/XML traversal with the packaged Rust/WASM scanner while preserving patch, snapshot, rollback, lifecycle, CLI, MCP, VS Code, and report contracts.
- Preserved normalized slide, shape, group, text-metric, and anomaly output for the existing fixture and generated 20, 1,000, and 7,500-shape fixtures across 30 measured runs.
- Reduced 7,500-shape median scan time from 609.607 ms to 138.565 ms, a 77.3% reduction and 4.40x speedup.
- Reduced 7,500-shape p95 scan time from 834.725 ms to 179.156 ms, a 78.5% reduction.
- Reduced 7,500-shape peak RSS from 275,512 KB to 219,392 KB, a 20.4% reduction.
- Produced a 189,413-byte optimized WASM artifact and removed `fast-xml-parser` from the SLIDEX-RAY dependency set.
- Reduced the final compressed VSIX to about 405 KB, approximately 9.7% smaller than 0.3.2 even after bundling WASM.
- Kept mutation, repair, rollback, and OpenXML patching in TypeScript.

Measurement conditions and the reproduction command are documented in [the PPTX native feasibility report](../../docs/pptx-native-feasibility.md): `npm run benchmark:native --workspace slidex-ray`.

[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![SLIDEX-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/slidex-ray/media/readme/slidex-ray-demo.gif)

SLIDEX-RAY lets your AI agent see and fix PowerPoint layout defects (clipping, overlap, text overflow) with compact, path-based output that is up to 77% smaller than a raw dump.

# SLIDEX-RAY

**For AI agents.**

An AI-agent MCP scanner and bounded repair engine for PowerPoint `.pptx` geometry, group-child layout, and text fitting.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.slidex-ray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching SLIDEX-RAY MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why Agents Like It

- **Token-lean by default.** A scan returns counts and short findings, not the shape tree: 76.8% smaller on the 3-slide test deck, and the gap widens with deck size. Compact JSON, errors first, `maxAnomalies` cap with an omitted count.
- **Never paste a report back.** Every scan is saved to `reportPath`; follow-up tools take that path. No large JSON round-trips through the context window.
- **Drill down on demand.** `slidex_get_shapes` reads one slide, trimmed text and no EMU noise. `detail=anomalies` adds evidence; `detail=full` is opt-in.
- **Self-driving fix loop.** `slidex_plan_patch` drafts safe-margin moves; `slidex_apply_patch` also takes inline `patches`, so no file authoring is needed. Each apply returns a compact verification, a diff, and `applyResultPath` for rollback.
- **Built-in playbook.** The server sends usage instructions on connect, so the agent knows the loop without a prompt.

```text
slidex_scan -> slidex_get_shapes -> slidex_plan_patch -> slidex_apply_patch -> verification (auto rollback on regression)
```

## Why This Exists

The agent receives slide, shape, group, coordinate, text-metric, and anomaly evidence. Repairs are restricted to allowlisted geometry and typography operations, then verified by a rescan. The agent must stop on stale hashes, unsupported nested groups, out-of-bounds results, or a regression that cannot be rolled back.

## Agent Capabilities

- Resolve slide order and hidden slides; report shape, group, normalized coordinate, and text-metric evidence.
- Detect estimated text overflow, shape overlap, safe-margin violations, and direct group-child overflow.
- Allow only move_shape, resize_shape, move_group_child, resize_group_child, set_text_autofit, and shrink_font_size.
- Support slide and group-local coordinate spaces for direct group children.
- Validate hashes and bounds, rescan, diff resolved/persisted/regressed findings, and roll back an exact snapshot.

## Agent Inputs and Outputs

- Input: `.pptx`.
- Tools: `slidex_scan`, `slidex_scan_workspace`, `slidex_get_shapes`, `slidex_diff_scans`, `slidex_plan_patch`, `slidex_apply_patch`, `slidex_heal`, and `slidex_rollback`.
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

[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![SLIDEX-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/slidex-ray/media/readme/slidex-ray-demo.gif)

SLIDEX-RAY finds layout, typography, brand-rule, and delivery defects in AI-generated PowerPoint decks, then exposes safe repairs to people and AI agents.

# SLIDEX-RAY

**For AI agents and the people reviewing their PowerPoint output.**

Use SLIDEX-RAY as a local MCP server, a VS Code linter, or a CLI. It scans `.pptx` files without uploading them, reports compact evidence, and applies only bounded deterministic repairs with verification and rollback.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)

## Try It in 30 Seconds

1. Install the extension:

   ```text
   ext install ShunsukeF.slidex-ray
   ```

2. Right-click a `.pptx` file in VS Code Explorer and select **SLIDEX-RAY: Scan Deck (Problems Panel)**. Findings open in VS Code's **Problems** view.
3. To use the agent repair loop, approve the local MCP server and paste this prompt into your AI chat:

   ```text
   Scan deck.pptx using SLIDEX-RAY. Apply only deterministic, safe font, margin,
   and layout fixes. Rescan and compare the reports. Return any remaining text
   overflows or non-automatable findings as evidence.
   ```

The server provides its repair playbook during MCP initialization:

```text
slidex_scan -> slidex_get_shapes -> slidex_plan_patch -> slidex_apply_patch -> verification (auto rollback on regression)
```

## Why Agents and Reviewers Use It

- **Token-lean by default.** A scan returns counts and short findings, not the shape tree: 76.8% smaller on the 3-slide test deck, and the gap widens with deck size. Compact JSON, errors first, `maxAnomalies` cap with an omitted count.
- **Never paste a report back.** Every scan is saved to `reportPath`; follow-up tools take that path. No large JSON round-trips through the context window.
- **Drill down on demand.** `slidex_get_shapes` reads one slide, trimmed text and no EMU noise. `detail=anomalies` adds evidence; `detail=full` is opt-in.
- **Profile-aware quality checks.** Select `presentation`, `plan`, or `partial`; the report records the active profile and diffing different profiles is rejected.
- **Self-driving fix loop.** `slidex_plan_patch` drafts deterministic safe-margin, font, style, table, and chart repairs; `slidex_apply_patch` also takes inline `patches`. Each apply returns a compact verification, a diff, and `applyResultPath` for rollback.
- **Built-in playbook.** The server sends usage instructions on connect, so the agent knows the loop without a prompt.

```text
slidex_scan -> slidex_get_shapes -> slidex_plan_patch -> slidex_apply_patch -> verification (auto rollback on regression)
```

## Why This Exists

The agent receives slide, shape, group, coordinate, text-metric, and anomaly evidence. Repairs are restricted to allowlisted geometry and typography operations, then verified by a rescan. The agent must stop on stale hashes, unsupported nested groups, out-of-bounds results, or a regression that cannot be rolled back.

## Agent Capabilities

- Resolve slide order and hidden slides; report shape, group, normalized coordinate, font, table, chart, and text-metric evidence.
- Detect text overflow, overlap, safe margins, group overflow, font inheritance/serif/size, misalignment, gaps, decorative effects, real-table defects, pseudo-tables, chart semantics, delivery-readiness issues, and cross-slide consistency drift.
- Scan locally rendered PNG files for dominant-color distribution, palette contrast, and red/green color-distinction risk through `slidex_scan_visual` or the `visual` CLI command.
- Plan bounded font-family, outline/effect, table border/alignment, and chart axis/gridline/border repairs in addition to existing geometry and autofit operations.
- Enforce opt-in project brand rules from `slidex.config.json`, including allowed fonts, brand colors, minimum font sizes, forbidden text patterns, and hidden-slide delivery policy.
- Emit CJK-aware `textBudget` targets for overflow and detect unresolved TBD/TODO/template/dummy markers.
- Route safe fixes through `replace_font_family` and agent-reviewed text rewrites through hash-guarded, style-preserving `replace_text`.
- Reject stale hashes, out-of-bounds patches, group/table/chart target mismatches, unsupported findings, and operation/anomaly mismatches.
- Rescan, reject profile or `configHash` drift, compare resolved/persisted/regressed findings, and roll back an exact snapshot after a regression.

## Brand Governance and Two-Lane Repair

Place `slidex.config.json` in the deck's directory or a parent directory, or pass `--config` / `configPath`. Every scan records the resolved path and a stable `configHash`; diffs with a different profile or config hash are rejected.

Create the file from a preset or an approved master deck:

```powershell
node dist/cli.cjs init --preset jp-biz
node dist/cli.cjs init --from ./approved-master.pptx
```

The VS Code command **SLIDEX-RAY: Initialize Brand Config (slidex.config.json)** provides the same workflow.

`init --from` never modifies the deck and writes only values that the theme or slide master declares and the slides agree with. Every candidate, with its reason, slide, and shape ID, is saved to `slidex.config.evidence.json`; review the `needs-review` entries and add them by hand. Images are considered for page margins only.

```json
{
  "version": 1,
  "defaultProfile": "presentation",
  "typography": {
    "allowedFontFamilies": ["Segoe UI", "Yu Gothic UI"],
    "minBodyFontSizePt": 11,
    "minTitleFontSizePt": 20
  },
  "palette": {
    "allowedHex": ["#0F172A", "#2563EB", "#F8FAFC"],
    "toleranceDeltaE": 3
  },
  "delivery": {
    "enableDefaultPlaceholders": true,
    "forbiddenPatterns": ["DRAFT", "CONFIDENTIAL_WIP"]
  }
}
```

Lane A is deterministic: `slidex_plan_patch` maps brand-font violations to allowed script-specific fonts, then `slidex_apply_patch` applies the patch with stale-font checks. Lane B is agent-authored: overflow and unresolved-marker findings provide a bounded target, and `slidex_get_shapes` provides `textHash`; the agent rewrites the text, then applies `replace_text` with `expectedTextHash`. Grouped shapes remain blocked.

## Agent Inputs and Outputs

- Input: `.pptx` for Open XML scans; local `.png` files for the optional visual scan.
- Profiles: `presentation` (default), `plan`, and `partial`.
- Tools: `slidex_scan`, `slidex_scan_workspace`, `slidex_scan_visual`, `slidex_get_shapes`, `slidex_diff_scans`, `slidex_plan_patch`, `slidex_apply_patch`, `slidex_heal`, and `slidex_rollback`.
- Output: structured findings with IDs, source locations, severity, evidence, profile, repair eligibility, and stop conditions.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## VS Code Problems Panel

Right-click a `.pptx` file in Explorer and run **SLIDEX-RAY: Scan Deck (Problems Panel)**. Each finding includes its rule ID and severity in the standard Problems view. Repairable findings can be compared before and after with the Problems Quick Fix or **SLIDEX-RAY: Compare Finding Repair (Before / After)**. The repair is applied to a copy under `.slidex/preview/`; the original PPTX is not modified. The target-area images are schematics drawn from the PPTX structure, not PowerPoint renderings. You can disable `slidexRay.autoScanOnSave` if you do not want changed decks to be rescanned automatically.

## CLI and GitHub Actions

Automation can invoke the packaged CLI and consume its JSON reports:

```powershell
node dist/cli.cjs init --preset default
node dist/cli.cjs scan <target.pptx> --profile presentation --config slidex.config.json --json slidex-report.json --fail-on-error
node dist/cli.cjs visual <slide-1.png> <slide-2.png> --json visual-report.json
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

Copy [`templates/github-actions/slidex-ray.yml`](templates/github-actions/slidex-ray.yml) into a repository that stores `.pptx` files. The template scans changed decks on pull requests, rescans all decks when `slidex.config.json` changes, writes a compact table to the GitHub Job Summary, and fails the check when errors remain or a deck cannot be scanned. It keeps scan reports as workflow artifacts for review.

The MCP tools listed above remain the authoritative agent interface. Visual scans do not render PowerPoint internally; pass PNG files produced by your approved local rendering step.

## Safety Boundary

- PPTX and PNG scans stay local; visual images are never uploaded by SLIDEX-RAY.
- Read-only scans do not mutate the source artifact.
- A repair-capable tool applies only its explicit deterministic operation/anomaly policy.
- Unsupported, ambiguous, stale, out-of-range, grouped, or unverified changes stop the loop.
- Semantic findings and visual palette evidence remain human-review signals; they do not prove that the presentation is correct.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

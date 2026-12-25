[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![PIPE-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/pipe-xray/media/readme/pipe-xray-demo.gif)

PIPE-X-RAY maps workflow dependencies and surfaces CI/CD security and impact risks.

# PIPE-X-RAY

**For AI agents.**

An AI-agent MCP static analyzer for GitHub Actions workflow security, dependencies, permissions, paths, caches, runtime controls, and job impact.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.pipe-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching PIPE-X-RAY MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent receives exact YAML locations, rule IDs, CWE and attack-path context where available, dependency traces, SARIF-compatible data, and minimum-remediation evidence. Scanning never executes a workflow, contacts GitHub Actions, or resolves secrets.

## Agent Capabilities

- Detect script injection, pull_request_target checkout risk, secrets inheritance and interpolation, self-hosted exposure, obsolete runtimes, and unpinned actions.
- Check needs errors, DAG cycles, write-all permissions, local paths, cache keys, and missing timeouts.
- Return exact YAML locations, SARIF-compatible output, rule explanation, CWE or attack-path context, and dependency traces.
- Scan or diff without workflow execution, network access, secret resolution, or YAML mutation.
- List setting drift across sibling workflows (timeouts, action refs, `with` inputs, shells, strategy flags) against a majority or file baseline.
- Align only the setting keys you allow, verify the whole group by rescan, and roll back automatically on regression.

## Workflow Drift Fix

1. `pipex_compare_workflows` lists each drifting `settingKey`, the baseline value, and whether each deviation is fixable. Select the group with `pattern` (for example `publish-*.yml`) or `files`. The baseline is the value shared by more than half of the workflows that hold the same job or step, or the workflow given as `baselinePath`.
2. `pipex_fix_drift` with `settings` returns a plan and a `planId` without writing. Call it again with `apply: true` and `expectedPlanId` to apply exactly that plan.
3. The fix replaces or inserts single scalar values in place, so comments, quoting of other values, and `${{ }}` expressions keep their bytes. It then rescans every workflow in the group and restores all of them when any new finding appears.
4. `pipex_restore_drift_fix` with the returned `snapshotId` restores the original bytes later. Snapshots are stored in `.xray/pipe-xray/snapshots/` under the workspace.

Never changed: `runs-on`, `permissions`, `with` inputs named like token, secret, pass, credential, key, auth, or cert (their values are redacted in the report), values that contain `${{ }}`, non-scalar or multi-line values, numbers whose text would not round-trip, and any file that uses YAML aliases. These are reported with `blockedBy` for a human decision. A group that contains a workflow that is not valid UTF-8 is rejected. With `baselinePath`, only jobs and steps that exist in the baseline file are compared.

## Agent Inputs and Outputs

- Input: GitHub Actions `.yml`, `.yaml`.
- Tools: `pipex_scan`, `pipex_scan_workspace`, `pipex_diff_scans`, `pipex_explain_rule`, `pipex_trace_dependency`, `pipex_compare_workflows`, `pipex_fix_drift`, and `pipex_restore_drift_fix`.
- Output: structured findings with IDs, source locations, severity, evidence, repair eligibility, and stop conditions.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
node dist/cli.cjs drift --pattern "publish-*.yml" --fail-on-drift
node dist/cli.cjs fix-drift --pattern "publish-*.yml" --setting <settingKey> [--apply --plan-id <planId>]
node dist/cli.cjs restore-drift <snapshotId>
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

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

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

## Agent Inputs and Outputs

- Input: GitHub Actions `.yml`, `.yaml`.
- Tools: `pipex_scan`, `pipex_scan_workspace`, `pipex_diff_scans`, `pipex_explain_rule`, and `pipex_trace_dependency`.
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

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

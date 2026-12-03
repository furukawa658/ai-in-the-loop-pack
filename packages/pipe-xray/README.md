# PIPE-X-RAY

[Japanese version](README.ja.md)

PIPE-X-RAY is a read-only GitHub Actions scanner. It normalizes workflows, jobs, steps, dependencies, matrix values, environments, and outputs into stable structured identities, then reports integrity, security, and runtime lifecycle findings through VS Code, CLI, SARIF, and stdio MCP.

![PIPE-X-RAY Problems and workflow graph](media/pipe-xray-overview.png)

## Detects

- Script injection from untrusted event expressions used directly in `run` (`PIPEX-SEC-001`).
- Untrusted pull request checkout in `pull_request_target` workflows (`PIPEX-SEC-002`).
- Broad `secrets: inherit` (`PIPEX-SEC-003`) and direct secret interpolation (`PIPEX-SEC-005`).
- Self-hosted runner exposure in externally triggerable workflows (`PIPEX-SEC-004`).
- Deprecated runner images and obsolete official Action majors (`PIPEX-OPS-001`).
- Invalid `needs`, DAG cycles, unpinned actions, `write-all` permissions, broken local paths, unsafe cache keys, and missing timeouts.

## VS Code

- Scan the active workflow or the complete workspace.
- See findings at their exact YAML line and column in Problems.
- Apply explicit Quick Fix actions for missing timeouts, `write-all`, and deprecated runners.
- Show the workflow dependency graph.
- Copy an AI remediation report with constraints, locations, evidence, and CWE metadata.
- Copy an MCP server configuration for VS Code, Claude Desktop, or another stdio MCP client.

Commands:

- `PIPE-X-RAY: Scan Active Workflow`
- `PIPE-X-RAY: Scan Workspace`
- `PIPE-X-RAY: Show Workflow Graph`
- `PIPE-X-RAY: Copy AI Report`
- `PIPE-X-RAY: Save AI Report`
- `PIPE-X-RAY: Copy MCP Configuration`

Suppress one rule on the next step or list specific IDs:

```yaml
# pipexray-ignore: PIPEX-SEC-001
- run: echo "${{ github.event.issue.title }}"
```

Configure rule activation and severity in `.pipexray.yml`:

```yaml
rules:
  PIPEX-SEC-001:
    severity: error
  PIPEX-SEC-004: false
```

## CLI

```powershell
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace .
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace . --format sarif --json report.sarif
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

MCP tools:

- `pipex_scan` and `pipex_scan_workspace` scan workflows without network access.
- `pipex_diff_scans` compares saved reports.
- `pipex_explain_rule` explains a rule, attack path, CWE, and minimum remediation.
- `pipex_trace_dependency` returns only the upstream and downstream jobs for a target job.

## Safety

PIPE-X-RAY performs local static analysis only. It does not execute workflows, contact GitHub Actions, resolve secrets, migrate providers, or mutate YAML during a scan. Quick Fixes only change YAML after the user explicitly selects them. Malformed and oversized YAML is rejected without changing the source file.

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0.

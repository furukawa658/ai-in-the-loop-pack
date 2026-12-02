# PIPE-X-RAY

[Japanese version](README.ja.md)

PIPE-X-RAY is a read-only GitHub Actions scanner. It normalizes workflows, jobs, steps, dependencies, matrix values, environments, and outputs into stable structured identities, then reports safety and integrity findings through CLI and stdio MCP.

## Detects

- Invalid `needs` references and workflow DAG cycles.
- Third-party actions not pinned to a commit SHA.
- `write-all` permissions at workflow or job scope.
- Missing local actions and reusable workflows.
- Missing cache keys and cache keys not derived from dependency inputs.
- Jobs without `timeout-minutes`.

## VS Code Commands

- `PIPE-X-RAY: Scan Active Workflow`
- `PIPE-X-RAY: Scan Workspace`
- `PIPE-X-RAY: Copy AI Report`
- `PIPE-X-RAY: Save AI Report`

Findings appear in VS Code Problems. The extension scans saved workflow files locally and exposes its stdio MCP server without executing or contacting GitHub Actions.

## CLI

```powershell
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace .
node dist/cli.cjs diff .\before.json .\after.json
```

MCP tools: `pipex_scan`, `pipex_scan_workspace`, and `pipex_diff_scans`.

## Safety

PIPE-X-RAY performs local static analysis only. It does not execute workflows, contact GitHub Actions, resolve secrets, mutate YAML, or migrate providers. Malformed and oversized YAML is rejected without changing the source file.

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0.

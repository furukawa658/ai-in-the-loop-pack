[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.think-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.think-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](../../LICENSE)

# THINK-X-RAY

> **New installations:** install `ShunsukeF.shintoghi`. It bundles THINK-X-RAY, Shintoghi, ContextTrim, and Hyogi in one extension. This standalone extension remains a compatibility release for existing users. The five MCP tool names and local `.xray` trace contract are unchanged.

**For AI coding agents that need to notice when their reasoning and edit loop is drifting.**

THINK-X-RAY records a local cognitive trace for task anchors, falsifiable hypotheses, file saves, terminal failures, and checkpoints. It converts that trace into deterministic `THINK-001` through `THINK-006` findings and exposes the same state through VS Code diagnostics and MCP tools.

It is part of the [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack).

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.think-xray)
- [Japanese README](README.ja.md)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack/tree/main/packages/think-xray)

## Agent Quick Start

1. Install `ShunsukeF.think-xray` and approve the local MCP server.
2. Call `thinkx_anchor` before editing with the goal, task kind, allowed paths, and invariants.
3. Call `thinkx_hypothesize` before a bug fix and run the registered verification command.
4. Run `thinkx_scan` after repeated failures or after five or more edits.
5. Use `thinkx_checkpoint` to persist verified progress and the next risks.

## What It Detects

| Rule | State | Detection |
| --- | --- | --- |
| `THINK-001` | Oscillation Loop | Recent saves restore the same content around the same lines in an A-B-A pattern. |
| `THINK-002` | Tunnel Vision | Three consecutive command failures have the same normalized error signature. |
| `THINK-003` | Scope Drift | The last three edits are outside the paths locked by the current anchor. |
| `THINK-004` | Blind Edit | A file is edited after a command failure without a recorded prior read. |
| `THINK-005` | Context Amnesia | Eight or more edit steps pass without a checkpoint. |
| `THINK-006` | Premature Abstraction | A newly created abstraction-shaped file appears during a `fix` task. |

The current status is `HEALTHY`, `DRIFTING`, `LOOPING`, or `STUCK`. Findings appear in VS Code Problems and in a status-bar item.

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `thinkx_anchor` | Lock the goal, task kind, allowed paths, and invariants. |
| `thinkx_hypothesize` | Register a falsifiable statement, verification command, and fallback plan. |
| `thinkx_record_event` | Record an edit or terminal execution event and return a fresh scan. |
| `thinkx_scan` | Return the deterministic X-RAY report and cognitive state. |
| `thinkx_checkpoint` | Store verified progress, rejected hypotheses, and remaining risks. |

## CLI

```bash
think-xray scan /path/to/workspace
think-xray heal /path/to/workspace
```

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `thinkXray.enabled` | `true` | Enables diagnostics and trace storage for the workspace. |
| `thinkXray.autoCapture` | `true` | Records file saves and terminal shell executions automatically. |

## Data And Limits

- Trace data stays in the workspace at `.xray/think-xray.sqlite`.
- THINK-X-RAY stores relative file paths, line ranges, content hashes, command text, normalized error summaries, anchors, hypotheses, and checkpoints.
- It does not upload trace data, content, or commands to a network service.
- It records a changed snippet hash, not the snippet body.
- Common token, password, secret, API-key, and Bearer-shaped values are redacted before persistence. Pattern redaction is not a complete secret detector; disable `thinkXray.autoCapture` for sensitive terminal sessions.
- Add `.xray/` to the workspace `.gitignore` so the local trace database is not committed.
- `hadPriorRead` is based on VS Code open, active-editor, and selection events. It is an observable proxy, not a guarantee that an agent understood the file.
- Terminal capture depends on VS Code shell integration. Missing shell integration reduces `THINK-002` and `THINK-004` coverage; explicit `thinkx_record_event` calls remain available.
- `THINK-006` is intentionally a suspicion signal. It does not change or block an abstraction.

## Requirements

- VS Code `1.102.0` or later.
- A trusted workspace. The extension is disabled in untrusted workspaces.
- VS Code shell integration for automatic terminal event capture.

## License

Apache-2.0.

[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![chaos-forge feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/chaos-forge/media/chaos-forge.jpg)

# ChaosForge

**For AI agents that must make local APIs fail in a reproducible way.**

ChaosForge is a zero-LLM deterministic chaos proxy and mock server for VS Code, CLI, and MCP. It injects repeatable HTTP status, timing, TCP, stream, authentication, state, header, CORS, and resource-boundary failures without random selection.

Part of [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack).

[Japanese README](README.ja.md) | [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Agent Quick Start

1. Install `ShunsukeF.chaos-forge` and approve the local MCP server.
2. Let the agent call `start_chaos_proxy` with a loopback `targetUrl`, or start standalone mock mode from `chaos-forge.json`.
3. Run the client test, read `get_chaos_events`, copy the replay command, repair the client, and repeat the exact sequence.

```powershell
code --install-extension ShunsukeF.chaos-forge
```

Example agent instruction:

> Start ChaosForge on port 4020 with the race-and-flaky profile, run the affected E2E test, inspect the ChaosForge events, repair the test-facing code, and rerun the same request sequence.

## Before And After

Before: a random fault tool fails on a different request, so the agent cannot distinguish product behavior from a flaky test.

After: the same trigger, route, request sequence, and profile produce the same rule, response, delay, cutoff, or state transition. The agent receives a machine-readable trace and replay command.

## Core Capabilities

- Reverse-proxy mode for an HTTP(S) loopback backend without changing application code.
- Standalone mock mode with explicit routes and fixture bodies.
- `CHAOS-001` through `CHAOS-024` across status, timing, socket, stream, authentication, state, wire-format, CORS, and resource boundaries.
- Deterministic `always`, rate, bitmask, every-N, and burst triggers.
- Per-request `X-Chaos-Rule`, `X-Chaos-Fail-Pattern`, `X-Chaos-Latency`, and `X-Chaos-Cut-At` headers.
- CLI, MCP, VS Code status bar, profile switcher, event stream, and replay-curl copy.
- No runtime LLM call and no random fault selection.

## Deterministic Rule Matrix

| Rule | Category | Behavior |
| --- | --- | --- |
| `CHAOS-001` | Status Storm | Cycles or masks `503`, `429`, `502`, and `504` |
| `CHAOS-002` | Retry-After Traps | Cycles seconds, HTTP-date, zero, and negative `Retry-After` |
| `CHAOS-003` | Redirect Loop | Cycles `301`, `302`, `307`, and `308` |
| `CHAOS-004` | False 200 | Returns empty, HTML, or error-JSON under `200 OK` |
| `CHAOS-005` | Status Edges | Injects `204`, `202`, `408`, `409`, `413`, and `422` |
| `CHAOS-006` | Out-of-Order Race | Delays odd and fast-tracks even request sequences |
| `CHAOS-007` | Latency Waveform | Uses fixed or deterministic sawtooth delay |
| `CHAOS-008` | TTFB Stall | Holds the response before the status line |
| `CHAOS-009` | Slow Drip | Streams bounded byte chunks at fixed intervals |
| `CHAOS-010` | Clock Skew | Offsets the `Date` header |
| `CHAOS-011` | Half-Close | Destroys the response socket at a configured ratio |
| `CHAOS-012` | Upload Reset | Resets the connection while receiving a request |
| `CHAOS-013` | Chunked Glitch | Omits the terminal chunk and disconnects |
| `CHAOS-014` | SSE Drop/Replay | Replays an SSE event and disconnects |
| `CHAOS-015` | Auth Refresh Storm | Rejects a fixed burst with `401` before success |
| `CHAOS-016` | Duplicate Arrival | Rejects repeated idempotency keys with `409` |
| `CHAOS-017` | Stale Read | Serves a bounded pre-write snapshot |
| `CHAOS-018` | Cursor Drift | Duplicates one item and drops the next |
| `CHAOS-019` | Content-Type Lie | Spoofs encoding or media type headers |
| `CHAOS-020` | Compression Mismatch | Declares gzip on raw bytes |
| `CHAOS-021` | CORS Failure | Blocks preflight or removes allow-origin |
| `CHAOS-022` | Cache/Cookie Poison | Adds immutable cache and bounded large cookie |
| `CHAOS-023` | Payload Bloat | Repeats payloads up to a validated limit |
| `CHAOS-024` | Nested JSON Bomb | Generates JSON only up to the configured depth |

## CLI

```bash
# Proxy an existing loopback backend
chaos-forge proxy --target http://127.0.0.1:5000 --port 4020 --profile race-and-flaky

# Run standalone routes from config
chaos-forge serve --config ./chaos-forge.json --port 4020 --profile passthrough

# Print a recorded request and its replay command
chaos-forge replay --trace ./.chaos-trace.jsonl --request-id cf_0004

# Start the stdio MCP server
chaos-forge --mcp
```

```json
{
  "port": 4020,
  "targetUrl": "http://127.0.0.1:5000",
  "traceFile": ".chaos-trace.jsonl",
  "maxPayloadRepetitions": 1000,
  "maxNestedJsonDepth": 1000,
  "maxRequestBodyBytes": 10000000,
  "upstreamTimeoutMs": 30000,
  "rules": [
    {
      "id": "checkout-503-mask",
      "rule": "CHAOS-001",
      "enabled": true,
      "method": "POST",
      "pathPattern": "/api/checkout",
      "trigger": { "type": "mask", "pattern": [0, 1, 0, 0] },
      "params": { "statuses": [503, 429] }
    }
  ]
}
```

## Per-Request Control

```ts
await page.setExtraHTTPHeaders({
  "X-Chaos-Rule": "CHAOS-001",
  "X-Chaos-Fail-Pattern": "1,0,1,0"
});
```

`X-Chaos-Latency` selects fixed latency. `X-Chaos-Cut-At` controls `CHAOS-011`. Unknown rule IDs are rejected with `400`.

## MCP Tools

- `start_chaos_proxy`: start loopback proxy or mock mode with a profile or explicit rules.
- `set_chaos_rule`: add or replace one rule on the running server.
- `get_chaos_events`: return recent rule, status, latency, outcome, and replay evidence.
- `stop_chaos_proxy`: stop the active server.

## VS Code Extension

- Status bar start and deterministic profile switcher.
- Chaos Event Stream view with request, rule, status, and latency.
- Copy Replay Command and Copy MCP Server Configuration commands.
- Automatic `chaos-forge.local` MCP registration.

| Setting | Default | Description |
| --- | --- | --- |
| `chaosForge.port` | `4020` | Loopback port |
| `chaosForge.targetUrl` | `""` | Optional loopback HTTP(S) upstream; empty selects mock mode |
| `chaosForge.defaultProfile` | `"race-and-flaky"` | Initial built-in profile |
| `chaosForge.configPath` | `"chaos-forge.json"` | Workspace-relative configuration |

## Safety And Limits

- The HTTP listener binds to loopback only.
- Proxy targets must be HTTP(S) loopback URLs without embedded credentials.
- Fault traces do not include request or response bodies.
- Payload repetition defaults to `1000` and is bounded to `10000`; nesting defaults to `1000` and is bounded to `2000`.
- Request bodies default to a `10 MB` limit, and upstream requests default to a `30 second` timeout.
- Trace and configuration paths are read only when explicitly configured or selected.
- TCP and HTTP stream faults are intended only for controlled local tests. A production endpoint is rejected as a proxy target.

## Development

```powershell
npm install
npm run check --workspace chaos-forge
npm test --workspace chaos-forge
npm run package --workspace chaos-forge
```

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

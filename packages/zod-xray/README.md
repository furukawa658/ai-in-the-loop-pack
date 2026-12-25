[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/packages/zod-xray/LICENSE.txt)

# ZOD-X-RAY: Zod schema guardrails for AI agents

For AI coding agents that generate or edit TypeScript Zod schemas and for developers who need to review the same result in VS Code. ZOD-X-RAY reports deterministic schema defects, returns safe repair edits, and exposes preview, fuzz, provider-compile, and dependency-slice tools.

[日本語版](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/packages/zod-xray/README.ja.md)


## Quick start

1. Install with `ext install ShunsukeF.zod-xray` and open a trusted workspace.
2. Open a TypeScript or TSX file that imports `zod` and run **ZOD-X-RAY: Scan Active Document**.
3. Review Problems and apply deterministic Quick Fixes. AI agents can call `zod_scan`, `zod_heal`, and the remaining four tools directly.

## Core rules: ZOD-001 through ZOD-011

- **ZOD-001**: JSON Schema or Structured Outputs incompatible Zod values.
- **ZOD-002**: Missing `strict`, `passthrough`, or `catchall` object policy.
- **ZOD-003**: Optional values that do not explicitly accept JSON `null`.
- **ZOD-004**: Contradictory bounds and empty enums.
- **ZOD-005**: Handwritten TypeScript type definitions duplicated by a Zod schema.
- **ZOD-006**: Recursive `z.lazy()` without an explicit type annotation.
- **ZOD-007**: LLM fields without semantic descriptions.
- **ZOD-008**: Strict-mode optional fields and reasoning fields ordered after conclusions.
- **ZOD-009**: Redundant Zod v4 `.optional().default(...)` chains.
- **ZOD-010**: Risky `z.coerce.boolean()` conversion.
- **ZOD-011**: Repeated parse or safeParse calls inside hot loops.

## Agent tools

| Tool | Result |
| --- | --- |
| `zod_scan` | Deterministic ZOD-001 through ZOD-011 diagnostics |
| `zod_heal` | A repaired source preview and remaining diagnostics |
| `zod_preview` | Resolved JSON Schema metadata and dependencies |
| `zod_fuzz` | Deterministic boundary, null, undefined, and shape cases |
| `zod_compile_llm_schema` | Strict schemas for OpenAI, Anthropic, Gemini, or universal consumers |
| `zod_slice` | Minimal source declarations for a schema and its dependencies |

## Commands and settings

- **ZOD-X-RAY: Scan Active Document**
- **ZOD-X-RAY: Scan Workspace**
- **ZOD-X-RAY: Apply Deterministic Repairs**
- `zod-xray.enabled` enables local diagnostics and defaults to `true`.

## Requirements, privacy, and limits

Requires VS Code 1.105.0 or later. Analysis runs locally and the MCP server rejects paths outside the workspace. ZOD-X-RAY is conservative: dynamic constructors, unresolved references, and custom validators are not guessed. MCP healing returns source for review and never edits workspace files itself. `z.coerce`, provider strict mode, and field-order checks should still be reviewed against the receiving API.

Support: [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues). License: MIT.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

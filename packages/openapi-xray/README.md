[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

![openapi-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/openapi-xray/media/openapi-xray.jpg)

# OPENAPI-X-RAY

For AI agents and developers that generate, edit, or review OpenAPI 3.1 YAML and JSON specifications. OPENAPI-X-RAY turns specification structure, split references, backend contracts, and live localhost responses into deterministic, machine-readable findings in VS Code, CLI, and MCP workflows.

A human installs the extension and approves MCP use. The active AI agent then scans the selected contract, applies only explicit bounded repairs, and rescans until the report is clean or a finding requires human review.

## Quick Start

1. Install `ShunsukeF.openapi-xray` with `ext install ShunsukeF.openapi-xray`, or install [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack).
2. Open an OpenAPI 3.1 YAML or JSON file in VS Code.
3. Run **OPENAPI-X-RAY: Scan Active Specification** and review Problems.
4. Use **OPENAPI-X-RAY: Apply Bounded Repairs** only for the edits reported as deterministic, then rescan.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## What It Checks

| Rules | Input | Detects | Bounded repair |
| --- | --- | --- | --- |
| `OAPI-000` | One YAML or JSON file | Parse failure or a version other than OpenAPI 3.1.x | Version-header edit when the source range is unambiguous |
| `OAPI-001` to `OAPI-012` | One OpenAPI 3.1 specification | Missing or duplicate `operationId`, broken local `$ref`, type constraint conflicts, legacy `nullable`, orphan `required`, path parameter mismatch, missing error or security response policy, strict-object guidance, example type drift, and circular references | Only localized edits with explicit source ranges; unsupported or ambiguous findings remain for review |
| `OAPI-009` | A saved JSON snapshot and the current specification | Removed operations, schemas, properties, or required fields | No automatic mutation; restore the contract or approve a breaking change |
| `OAPI-013` | A split OpenAPI project | Missing external files, invalid JSON Pointers, project-root escapes, and cross-file cycles | Read-only traversal |
| `OAPI-014` | OpenAPI plus C# or TypeScript routes | Missing, undocumented, or parameter-mismatched routes | Read-only contract comparison |
| `OAPI-015` | OpenAPI plus C# DTOs or TypeScript models | Missing properties, type drift, requiredness drift, and nullability drift | Read-only contract comparison |
| `OAPI-016` | A running localhost API | Undocumented status codes, 5xx responses, missing required response properties, and JSON Schema type drift | Read-only GET requests by default |

The parser records source offsets and applies edits in reverse order. A repair rescans the result and rolls back when the error count increases. YAML comments and unrelated key ordering are not serialized wholesale.

## VS Code

The extension contributes:

- `OPENAPI-X-RAY: Scan Active Specification`
- `OPENAPI-X-RAY: Scan Workspace`
- `OPENAPI-X-RAY: Apply Bounded Repairs`
- `OPENAPI-X-RAY: Copy MCP Configuration`

Saving an OpenAPI-looking YAML, JSON, or JSONC document triggers a scan by default. This can be disabled with `openapiXray.autoScanOnSave`.

## MCP Tools

- `openapi_scan`
- `openapi_heal`
- `openapi_scan_project`
- `openapi_check_drift`
- `openapi_probe`
- `openapi_slice`

OPENAPI-X-RAY registers its stdio MCP server automatically in supported VS Code environments. `openapi_probe` accepts only `localhost`, `127.0.0.1`, or `::1` base URLs. It sends GET requests by default; non-GET requests require explicit `safeMethodsOnly: false`. `authHeader`, when supplied by the caller, is held in memory for the request and is not written into the report.

## CLI

```powershell
node dist/cli.cjs scan .\openapi.yaml
node dist/cli.cjs heal .\openapi.yaml --passes 3
node dist/cli.cjs scan-project .\openapi.yaml
node dist/cli.cjs check-drift .\openapi.yaml .\src
node dist/cli.cjs check-schema .\openapi.yaml .\src
node dist/cli.cjs probe .\openapi.yaml http://localhost:5000
node dist/cli.cjs slice .\openapi.yaml /api/orders --out .\openapi-orders.yaml
node dist/cli.cjs snapshot .\openapi.yaml .\openapi.snapshot.json
node dist/cli.cjs scan .\openapi.yaml --snapshot .\openapi.snapshot.json
```

## Context Slicing

`openapi_slice` keeps selected path prefixes and follows local `#/components/...` references transitively. It produces a smaller, self-contained OpenAPI 3.1 document for a focused agent task. The reduction ratio is reported, but it is an input-dependent result rather than a performance guarantee.

## Safety And Limitations

- Parsing, static checks, repair, slicing, and snapshots run on local files.
- Runtime probing is opt-in and restricted to loopback hosts. It is not a general external HTTP client.
- Non-GET probes, authentication, redirects, and server state changes require deliberate caller input; reports do not include authorization values.
- OpenAPI static checks do not replace JSON Schema validators, compiler type resolution, API execution tests, or security review.
- C# and TypeScript contract extraction intentionally covers common route, record/class, interface/type patterns; generated or dynamically composed routes can require a project-specific parser.
- Automatic repair is limited to source ranges that pass overlap checks and regression rescan.

## Part Of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs OPENAPI-X-RAY with deterministic checks for generated code, documents, Office files, PDFs, diagrams, tests, and CI workflows.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

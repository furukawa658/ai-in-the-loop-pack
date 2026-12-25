[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-web-api-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-web-api-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![xray-web-api-pack feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/xray-web-api-pack/media/xray-web-api-pack.jpg)

# X-RAY Web and API Testing Pack

**For AI agents that validate TypeScript projects, accessibility, API contracts, browser tests, mock data, and browser or desktop UI state.**

Install seven related X-RAY extensions in one step. The pack supports a closed verification loop: inspect the TypeScript project, scan accessibility, validate the contract, create deterministic edge fixtures, run mock or UI checks, diagnose Playwright tests, and rescan after a bounded repair.

## Quick Start

1. Install `ShunsukeF.xray-web-api-pack` in VS Code and approve its MCP servers.
2. Open the API contract, schema, fixture, Playwright test, or UI target.
3. Ask the agent to select the matching X-RAY tool and verify the change with evidence.

```text
Map TypeScript impact, validate accessibility, OpenAPI and Zod contracts,
generate boundary fixtures, scan Playwright tests, inspect the UI,
and stop with traceable failures.
```

## Included Extensions

| Extension | Input | AI-agent role |
| --- | --- | --- |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | `.ts`, `.tsx`, `.mts`, `.cts` | Project map, symbol impact, scan, bounded repair, and report diff |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | HTML and local browser pages | axe-core static/CDP scan, deterministic repair, and report diff |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 YAML / JSON | Scan, repair, drift, probe, and context slice |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zod schemas | Schema scan, repair, preview, fuzz, and LLM JSON Schema |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | `*.spec.*`, `*.test.*` | Test scan, repair, and mutation guards |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | OpenAPI, Zod, DTO, fixture schemas | Edge fixtures, bias audit, healing, and mock server |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UIA and CDP browser UI | Scan and action evidence |

Choose the [AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) when the same workflow also covers Office artifacts, CI resilience, and language-specific static analysis.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

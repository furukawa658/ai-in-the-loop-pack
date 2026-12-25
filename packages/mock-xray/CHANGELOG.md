# Changelog

## 0.2.1

- Remove the retired Visual Studio Marketplace badge while keeping the direct Marketplace installation link.

## 0.2.0

- Share the TypeScript AST Zod contract parser with ZOD-X-RAY through `@ai-in-the-loop/xray-core`.
- Remove latency and flaky fault injection from the fixture server; ChaosForge owns deterministic fault injection.
- Keep profile selection, contract validation, trace export, and GET replay in MOCK-X-RAY.

## 0.1.0

- Add deterministic edge-case fixture generation (`MOCK-001` through `MOCK-010`) from OpenAPI 3.x, Zod, and C# DTO schemas.
- Add JSON and `node:sqlite` fixture export.
- Add happy-path bias scanner (`MOCK-AUDIT-001` through `008`) and non-destructive self-healing.
- Add snapshot diff and chaos mock HTTP server (`X-Mock-Profile`, `X-Mock-Case`, `X-Mock-Latency`, `X-Mock-Flaky`).
- Add CLI, stdio MCP server, and VS Code diagnostics with automatic MCP registration.
- Add this extension to AI-IN-THE-LOOP PACK.

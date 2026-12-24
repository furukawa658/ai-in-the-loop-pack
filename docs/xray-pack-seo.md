# X-RAY Pack Marketplace SEO

## Purpose

The X-RAY extensions remain independently installable. Purpose Packs exist only where users are likely to install the same extensions together. The complete pack remains available for users who need the full portfolio.

## Installation Units

| Marketplace pack | Repeated user workflow | Members |
| --- | --- | --- |
| X-RAY Office Pack | Office artifact generation and review | SLIDEX-RAY, SHEET-X-RAY, DOC-X-RAY, PDF-X-RAY, OCR-X-RAY |
| X-RAY Docs Pack | Markdown, MDX, and diagram authoring | DOC-X-RAY, MDX-X-RAY, DIAGRAM-X-RAY |
| X-RAY .NET Pack | C# and Blazor implementation | CSHARP-X-RAY, BLAZOR-X-RAY |
| X-RAY Web and API Testing Pack | Contract, schema, fixture, Playwright, and UI verification | OPENAPI-X-RAY, ZOD-X-RAY, PLAYWRIGHT-X-RAY, MOCK-X-RAY, UI-X-RAY |
| X-RAY CI and Resilience Pack | CI workflow and failure-handling verification | PIPE-X-RAY, MOCK-X-RAY, ChaosForge |
| AI-IN-THE-LOOP Complete X-RAY Pack | All supported artifact, language, API, CI, UI, and resilience workflows | All 19 existing extensions |

JAVA-X-RAY, PYTHON-X-RAY, and RUST-X-RAY remain standalone because they map to separate language toolchains and user workflows.

## Marketplace Keyword Policy

The extension manifest permits 30 keywords. Every pack uses direct terms supported by its `extensionPack` members, README, or shipped implementation.

- Broad discovery terms identify the extension class: `x-ray`, `extension-pack`, `mcp`, `ai-agent`, `copilot`.
- Workflow terms identify why users search: `office-files`, `documentation`, `csharp`, `dotnet`, `web-testing`, `github-actions`, `chaos-engineering`.
- Format and framework terms identify the concrete scope: `pptx`, `xlsx`, `docx`, `mermaid`, `openapi`, `zod`, `playwright`.
- Unrelated popularity terms, competitor names, unsupported platforms, and claims about ranking or traffic are excluded.

The Complete Pack uses all 30 available keywords. Each purpose pack uses 11 to 14 more specific keywords to avoid diluting its search intent.

## GitHub Topics

Use these 20 repository topics after the release PR is merged:

1. `ai-agents`
2. `vscode-extension`
3. `vscode-extension-pack`
4. `model-context-protocol`
5. `ai-in-the-loop`
6. `xray`
7. `static-analysis`
8. `linter`
9. `artifact-validation`
10. `github-actions`
11. `playwright`
12. `openapi`
13. `api-contract-testing`
14. `chaos-engineering`
15. `json-schema`
16. `markdown`
17. `mermaid`
18. `csharp`
19. `dotnet`
20. `rust`

This mix covers product identity, VS Code discovery, AI/MCP usage, validation capabilities, workflows, and representative supported technologies. Popularity is not asserted for an individual topic; relevance to the repository implementation is the primary selection rule.

## Release Surface

- The `publish-purpose-packs.yml` workflow resolves the target package from the release tag.
- Each pack has a matching `<pack-name>-v<version>` tag.
- The workflow packages one VSIX, verifies bilingual README and icon inclusion, creates or updates the GitHub Release, and publishes that VSIX to the Marketplace.
- Existing leaf extension workflows and their release tags remain unchanged.
- The complete pack keeps the existing extension ID and adds `pack-v0.18.0` as its release tag.

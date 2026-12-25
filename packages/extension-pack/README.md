[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![AI-IN-THE-LOOP PACK: AI Linter for Generated Artifacts feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/extension-pack/media/readme/ai-in-the-loop-pack-demo.gif)

One install gives AI agents format-specific scanners for generated artifacts and source.

# AI-IN-THE-LOOP Complete X-RAY Pack

**For AI agents that need every X-RAY family in one VS Code install.**

The complete AI-agent MCP extension pack installs deterministic X-RAY tools for generated presentations, spreadsheets, documents, PDFs, diagrams, MDX, Playwright tests, OpenAPI contracts, TypeScript Zod schemas, Java, C#, Blazor, Rust, Python, Windows/browser UI workflows, GitHub Actions, mock data, and local resilience testing.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.ai-in-the-loop-pack` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching AI-IN-THE-LOOP PACK MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Choose an X-RAY Purpose Pack

Install the complete pack only when one agent handles the full X-RAY portfolio. For a narrower workflow, start with the matching purpose pack:

| Purpose | Marketplace Pack | Included families |
| --- | --- | --- |
| Office artifacts | [X-RAY Office Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack) | PowerPoint, Excel, Word, PDF, OCR |
| Documentation | [X-RAY Docs Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack) | DOCX, Markdown, MDX, Mermaid, draw.io, SVG |
| .NET | [X-RAY .NET Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack) | C#, ASP.NET Core, EF Core, Blazor |
| Web and API testing | [X-RAY Web and API Testing Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack) | TypeScript, accessibility, OpenAPI, Zod, Playwright, mock data, UI |
| CI and resilience | [X-RAY CI and Resilience Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack) | GitHub Actions, mock server, fault injection |

[Java](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray), [Python](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray), and [Rust](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) remain standalone because they serve distinct language toolchains and installation workflows.

## Why This Exists

The complete pack installs twenty-one specialist extensions so the active AI agent can select the right scanner, generator, verifier, or deterministic fault injector for the current task.

DOC-X-RAY and DIAGRAM-X-RAY now share stable Mermaid target IDs, content hashes, source spans, and heading context. The agent can correlate document-level and diagram-level findings for the exact same block, then distinguish automatic fixes from AI or human review.

## Agent Capabilities

- Bundles twenty-one specialist local MCP servers into one Marketplace install.
- Correlates DOC-X-RAY document evidence with DIAGRAM-X-RAY Mermaid evidence through shared block identity.
- Lets the agent choose the server by artifact type without a separate manual configuration step.
- Keeps report contracts, review disposition, diff classification, and bounded-repair policy product-specific.

## Bundled Agent Tools

| Product | Version | Installs | Agent role |
| --- | --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | PowerPoint scan, bounded repair, diff, and rollback |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | XLSX and CSV diagnostics |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | DOCX and Markdown structure diagnostics |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions static analysis |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | PDF diagnostics and bounded repair |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | `0.1.0` | New at this release | Windows OCR for images and scanned PDFs with glossary grounding and safe redaction copies |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Deterministic Mermaid/draw.io composition, structural diagnostics, and bounded repair |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | MDX diagnostics and bounded repair |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | Playwright test diagnostics, bounded repair, and mutation guards |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | Java 17/21 and Spring Boot/JPA diagnostics with bounded source repair |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | [![CSHARP-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | [![CSHARP-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | C#, ASP.NET Core, EF Core, IIS, and cross-file DI diagnostics with bounded source repair |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | [![BLAZOR-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | [![BLAZOR-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | .NET 10 Blazor diagnostics, safe repair, component topology, impact analysis, and scaffolding |
| [RUST-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | [![RUST-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | [![RUST-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | Rust AST diagnostics and guarded source or Cargo.toml repair |
| [PYTHON-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | [![PYTHON-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | [![PYTHON-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | Python project maps, symbol impact, AI-focused scans, and guarded self-healing for coding agents |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | [![TYPESCRIPT-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.typescript-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | [![TYPESCRIPT-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.typescript-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | TypeScript project maps, symbol impact, cycle and boundary checks, bounded repair, and report diff |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | [![OPENAPI-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | [![OPENAPI-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 scan, bounded repair, split reference, contract drift, runtime probe, and context slicing |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | [![UI-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | [![UI-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UI Automation and CDP browser scan, action, and diff |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | [![A11Y-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.a11y-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | [![A11Y-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.a11y-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | axe-core HTML and CDP accessibility scan, bounded repair, probe, and report diff |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | [![ZOD-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | [![ZOD-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zod schema scan, safe repair previews, strict LLM JSON Schema, deterministic fuzz inputs, and dependency slices |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | [![MOCK-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.mock-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | [![MOCK-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mock-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | Deterministic edge-case JSON/SQLite fixtures, fixture bias audit and healing, and a contract-aware fixture server from OpenAPI, Zod, and C# DTOs |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [![ChaosForge version](https://vsmarketplacebadges.dev/version/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [![ChaosForge installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | Reproducible loopback HTTP/TCP/stream/state/protocol/resource fault injection through CLI, MCP, and VS Code |

## Safety Boundary

- Scanning and static analysis stay local.
- Read-only scans do not mutate the source artifact.
- A repair-capable tool applies only its explicit deterministic policy.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Regeneration belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

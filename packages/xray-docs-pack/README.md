[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-docs-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-docs-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![xray-docs-pack feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/xray-docs-pack/media/xray-docs-pack.jpg)

# X-RAY Docs Pack

**For AI agents that write and verify Markdown, MDX, DOCX, Mermaid, draw.io, and SVG documentation.**

Install the X-RAY tools for documentation structure and diagrams with one Marketplace entry. The agent can scan source text, correlate Mermaid blocks with document evidence, compose diagrams, and apply only deterministic repairs.

## Quick Start

1. Install `ShunsukeF.xray-docs-pack` in VS Code and approve its MCP servers.
2. Open or generate the documentation target.
3. Ask the agent to scan the document and diagrams, repair allowed findings, and compare the reports.

```text
Validate this technical document and its Mermaid diagrams, preserve source intent,
repair only deterministic findings, rescan, and return anything that needs human review.
```

## Included Extensions

| Extension | Input | AI-agent role |
| --- | --- | --- |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, Markdown | Structure diagnostics, evidence slices, and handoff |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `.mdx` | MDX diagnostics and bounded repair |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Mermaid, draw.io, SVG, Markdown | Diagram composition, scan, repair, and diff |

## Why a Documentation Pack

DOC-X-RAY and DIAGRAM-X-RAY share target identity, content hashes, source spans, and heading context for Mermaid blocks. This pack keeps those related tools in one installation unit without installing Office, language-specific, or resilience scanners.

Choose the [AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) when the same agent also validates code and non-document artifacts.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

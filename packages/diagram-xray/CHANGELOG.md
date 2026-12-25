# Changelog

## 0.2.1 - 2026-12-25

- Updated Marketplace discovery metadata and README acquisition guidance.

## 0.2.0 - 2026-12-11

- Add `diagramx_compose` for deterministic Mermaid and draw.io generation from logical graph JSON.
- Add `.drawio`, `.dio`, compressed diagram, and `.drawio.svg` scanning with `DIAG-DRAWIO-001` through `009`.
- Add bounded draw.io geometry repair with serialized re-scan and idempotence verification.
- Expose composition and draw.io handling through VS Code, CLI, MCP, workspace scans, and save-time diagnostics.

## 0.1.6 - 2026-12-10

- Correlate Mermaid findings with DOC-X-RAY through a shared target ID, content hash, source range, and heading context.
- Detect empty diagrams, missing declarations, duplicate edges, self-loops, empty decisions, and oversized labels.
- Classify deterministic and semantic findings with explicit review disposition for AI-in-the-loop operation.

## 0.1.5 - 2026-12-08

- Added a feature spotlight GIF to the Marketplace README first view.

## 0.1.4 - 2026-12-07

- Share Mermaid extraction and scanning rules with Markdown-aware X-RAY tools.
- Preserve original Markdown line locations and repair only explicit Mermaid fences.
- Detect unclosed Mermaid fences with deterministic source evidence.

## 0.1.3 - 2026-12-07

- Reframed the Marketplace README and package metadata around AI-agent MCP use.
- Synchronized the MCP server version with the package version.

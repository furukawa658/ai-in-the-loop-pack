[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-office-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-office-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![xray-office-pack feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/xray-office-pack/media/xray-office-pack.jpg)

# X-RAY Office Pack

**For AI agents that create, review, or repair Office artifacts in VS Code.**

Install the five X-RAY extensions for PowerPoint, Excel, Word, PDF, OCR, and scanned documents with one Marketplace entry. The AI agent selects the scanner by file type and consumes deterministic, machine-readable findings.

## Quick Start

1. Install `ShunsukeF.xray-office-pack` in VS Code and approve its MCP servers.
2. Open or generate a supported document.
3. Ask the active agent to scan it, follow the reported repair policy, and rescan until the report converges.

```text
Scan this PowerPoint with the matching X-RAY tool, apply only allowed repairs,
rescan, compare the reports, and return unresolved findings with evidence.
```

## Included Extensions

| Extension | Input | AI-agent role |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | Presentation scan, bounded repair, diff, and rollback |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`, `.csv` | Spreadsheet and table diagnostics |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, Markdown | Document structure scan and evidence slicing |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `.pdf` | PDF diagnostics and bounded repair |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | Images, scanned PDFs | OCR read, scan, glossary, and safe sidecar creation |

## Choose the Pack That Matches the Work

Choose this pack when office artifacts are the repeated workflow. Install a single extension directly when only one format is needed. Choose the [AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) when the same agent also validates code, diagrams, APIs, CI, UI, and resilience boundaries.

## Safety Model

Scans run locally. Repair-capable tools accept only explicit bounded operations, reject stale evidence, and stop when source regeneration or human approval is required.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

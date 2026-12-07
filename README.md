[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# AI-IN-THE-LOOP PACK

VS Code users and AI agents need to verify generated presentations, spreadsheets, documents, PDFs, diagrams, C# source, MDX, Playwright tests, and GitHub Actions workflows when structural, runtime, dependency, or metadata defects are easy to miss.

Install nine X-ray extensions together to get deterministic scans, structured findings, and bounded repair workflows, then verify the result with a rescan.

## Quick Start

1. Install the pack: `ext install ShunsukeF.ai-in-the-loop-pack`.
2. Open a supported artifact in VS Code.
3. Run the matching X-ray scan command, review **Problems**, and rescan after any supported repair.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Repository Structure

```text
packages/
  xray-core/       # Shared types, diffs, reports, and CLI/MCP contracts
  slidex-ray/      # PPTX scanner and VS Code extension
  playwright-xray/ # Playwright test scanner and VS Code extension
  csharp-xray/     # C# and .NET static scanner and VS Code extension
  extension-pack/  # Extension Pack for published X-ray extensions
docs/              # Design, release gates, and concept documents
icons/             # Approved product icon series
```

## Common X-Ray Loop

```text
scan -> observe -> plan -> apply -> rescan -> diff -> rollback | converge
```

Each phase has a specific role:

- `scan`: Extract the target artifact deterministically.
- `observe`: Return IDs, coordinates, text, dependencies, and numeric evidence instead of only an image.
- `plan`: Convert findings into small structured patches.
- `apply`: Apply a patch only to the targeted elements and preserve the previous state.
- `diff`: Classify findings as resolved, remaining, or newly regressed.
- `rollback`: Restore the previous state when regression or expansion is detected.
- `converge`: Stop when critical findings reach zero or the retry or human-review boundary is reached.

Version 0.1 exposed `scan` and `diff`. Version 0.2 added `apply`, explicit rollback, and a one-attempt `heal` path. Version 0.3 keeps the same lifecycle while adding direct group-child geometry and bounded typography operations.

## Published Product Lineup

| Product | Version | Target | Marketplace state |
| --- | --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `0.3.2` | `.pptx` | Published; bounded geometry and typography repair |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `0.1.4` | `.xlsx`, `.csv` | Published; read-only spreadsheet diagnostics |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `0.2.0` | `.docx`, Markdown | Published; Rust/WASM DOCX extraction and TypeScript Markdown diagnostics |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | `0.2.2` | GitHub Actions | Published; workflow diagnostics and dependency tracing |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `0.1.2` | `.pdf` | Published; diagnostics and bounded metadata or blank-page repair |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | `0.1.2` | Mermaid, SVG | Published; diagnostics and bounded Mermaid repair |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `0.1.0` | `.mdx` | Diagnostics and bounded JSX blank-line repair |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | `0.1.0` | `*.spec.*`, `*.test.*` | Static Playwright test diagnostics and bounded repairs |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray) | `0.1.0` | `.cs`, `.csproj`, `web.config` | C#, ASP.NET Core, EF Core, IIS, and cross-file DI diagnostics with bounded repairs |
| [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | `0.8.0` | All targets above | Installs all nine X-ray extensions |

## Development

```powershell
npm install
npm run build
npm run check
npm test
npm run package:slidex-ray
npm run package:csharp-xray
```

## Design Sources

See the following documents for detailed design decisions and the structured concept work:

- [Product Roadmap](docs/product-roadmap.md)
- [AI-IN-THE-LOOP Concept Design](docs/ai-in-the-loop-design.md)
- [SlideX-ray Marketplace Plan](docs/slidex-ray-marketplace-plan.md)
- [Release Gates](docs/release-gates.md)

## License

Apache License 2.0.

# AI-IN-THE-LOOP PACK

[Japanese version](README.ja.md)

A monorepo of VS Code extensions, CLIs, and MCP servers that let AI observe, validate, and revise the artifacts it generates or edits.

The first published product is **SLIDEX-RAY**. Version 0.1 scans PPTX files without modifying them and returns slide order, shape coordinates, text density, overflow, overlaps, and margin violations as structured JSON. Automatic PPTX rewriting will be added in v0.2 or later through a verified patch workflow.

## Repository Structure

```text
packages/
  xray-core/       # Shared types, diffs, reports, and CLI/MCP contracts
  slidex-ray/      # PPTX scanner and VS Code extension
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

Version 0.1 exposes `scan` and `diff` to Marketplace users. The shared contracts for `apply`, `rollback`, and `heal` are defined in advance.

## Initial Product Lineup

| Product | Target | Status |
| --- | --- | --- |
| SLIDEX-RAY | `.pptx` | v0.1 implementation target |
| SHEET-X-RAY | `.xlsx`, CSV | Designed, not implemented |
| DOC-X-RAY | `.docx`, PDF, Markdown | Designed, not implemented |
| PIPE-X-RAY | GitHub Actions, GitLab CI, and similar tools | Designed, not implemented |
| AI-IN-THE-LOOP PACK | X-ray extension suite | Distributed after individual extensions are published |

## Development

```powershell
npm install
npm run build
npm run check
npm test
npm run package:slidex-ray
```

## Design Sources

See the following documents for detailed design decisions and the structured concept work:

- [Product Roadmap](docs/product-roadmap.md)
- [AI-IN-THE-LOOP Concept Design](docs/ai-in-the-loop-design.md)
- [SlideX-ray Marketplace Plan](docs/slidex-ray-marketplace-plan.md)
- [Release Gates](docs/release-gates.md)

## License

Apache License 2.0.

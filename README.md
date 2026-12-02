# AI-IN-THE-LOOP PACK

[Japanese version](README.ja.md)

A monorepo of VS Code extensions, CLIs, and MCP servers that let AI observe, validate, and revise the artifacts it generates or edits.

The first published product is **SLIDEX-RAY**. Version 0.1 established read-only PPTX scanning. The v0.2 release candidate adds hash-validated shape position and size patches, snapshot restoration, rescan, diff, rollback, CLI/MCP controls, and a VS Code Quick Fix for safe-margin findings.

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

Version 0.1 exposed `scan` and `diff`. The v0.2 candidate adds `apply`, explicit rollback, and a one-attempt `heal` path within a domain-specific operation allowlist.

## Initial Product Lineup

| Product | Target | Status |
| --- | --- | --- |
| SLIDEX-RAY | `.pptx` | v0.2 release candidate |
| SHEET-X-RAY | `.xlsx`, CSV | v0.1 extension release candidate |
| DOC-X-RAY | `.docx`, Markdown; PDF planned | v0.1 extension release candidate |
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

[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# DOC-X-RAY

VS Code users and AI agents need to validate Markdown and DOCX structure without rewriting headings, links, tables, relationships, or source text.

DOC-X-RAY performs read-only scans and returns stable document, block, section, paragraph, table, header, footer, image, and relationship evidence through VS Code, CLI, and MCP. DOCX ZIP/XML scanning runs in a bundled Rust/WebAssembly core; Markdown and the VS Code, CLI, MCP, and report layers remain TypeScript.

The 10,000-paragraph production benchmark records 37.923 ms median, 46.817 ms p95, and 156,164 KB peak RSS: 35.2%, 48.7%, and 51.6% below the TypeScript investigation baseline. The optimized WASM core is 145,763 bytes, and the packaged 0.2.0 VSIX is about 314 KB.

## Quick Start

1. Install it: `ext install ShunsukeF.doc-xray`.
2. Open a Markdown or `.docx` file in VS Code.
3. Run **DOC-X-RAY: Scan Active Document**, review **Problems**, and compare saved reports after source changes.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Detects

- Heading level jumps.
- Duplicate explicit or generated heading IDs.
- Broken local anchor links.
- Malformed GFM table delimiters and row column counts.
- Broken DOCX relationships and invalid numbering references.
- Source identity and line evidence for each finding.

Code fences, external links, and unsupported document formats are not parsed as Markdown structure.

## VS Code Commands

- `DOC-X-RAY: Scan Active Document`
- `DOC-X-RAY: Scan Workspace`
- `DOC-X-RAY: Copy AI Report`
- `DOC-X-RAY: Save AI Report`

Findings appear in VS Code Problems. The extension scans saved Markdown and DOCX files and discovers its local stdio MCP server automatically.

## CLI

```powershell
node dist/cli.cjs scan .\guide.md
node dist/cli.cjs scan .\guide.md --max-bytes 5242880
node dist/cli.cjs diff .\before.json .\after.json
```

MCP tools: `docx_scan`, `docx_scan_workspace`, and `docx_diff_scans`.

## Safety

Scanning is read-only. It does not rewrite Markdown, mutate DOCX, infer semantics, render browser output, or modify text. Inputs and DOCX archives above configured byte, entry, expansion, or entity limits are rejected before trusted parsing.

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0.

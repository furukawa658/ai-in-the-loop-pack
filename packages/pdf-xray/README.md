[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![PDF-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/pdf-xray/media/readme/pdf-xray-demo.gif)

PDF-X-RAY finds document risks before a PDF is shared or archived.

# PDF-X-RAY

**For AI agents.**

An AI-agent MCP scanner and bounded repair engine for PDF fonts, text boundaries, blank pages, local links, metadata, and raster-image DPI.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.pdf-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching PDF-X-RAY MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent can repair only conclusive blank-page and metadata findings. Font embedding, page layout, links, and effective-DPI findings are returned for source-side regeneration. The agent must rescan and classify findings rather than silently claiming a visual fix.

## Agent Capabilities

- Detect unembedded fonts, missing CJK ToUnicode evidence, and text origins outside configured page margins.
- Detect blank pages, file or local-path links, placeholder titles, exposed author or creator metadata, and low effective-DPI raster images.
- Repair only conclusive blank-page and title or personal-metadata findings.
- Return font embedding, layout, link, and DPI findings to source regeneration when direct PDF repair would guess at intent.

## Agent Inputs and Outputs

- Input: `.pdf`.
- Tools: `pdfx_scan`, `pdfx_repair`, `pdfx_scan_workspace`, and `pdfx_diff_scans`.
- Output: structured findings with IDs, source locations, severity, evidence, repair eligibility, and stop conditions.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

CLI subcommands and repair inputs are extension-specific. The MCP tools listed above are the authoritative agent interface.

## Read Scanned PDFs First

PDF-X-RAY checks a PDF's structural quality. For image-only or scanned pages, use [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) to extract local, searchable Markdown before reviewing the content.

## Safety Boundary

- Scanning and static analysis stay local.
- Read-only scans do not mutate the source artifact.
- A repair-capable tool applies only its explicit deterministic policy.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Regeneration belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

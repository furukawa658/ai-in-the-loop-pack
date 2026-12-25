[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![DOC-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/doc-xray/media/readme/doc-xray-demo.gif)

DOC-X-RAY turns document structure into deterministic evidence for AI review and correlates embedded Mermaid diagrams with DIAGRAM-X-RAY.

# DOC-X-RAY

**For AI agents.**

An AI-agent MCP scanner for deterministic Markdown and DOCX structure, block, relationship, numbering, link, header, footer, and image evidence.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.doc-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Scan the target and retain its `targetHash` and stable block IDs.
4. Read only the relevant Markdown heading subtree or DOCX block with `docx_read_slice`.
5. Use `docx_handoff` when a finding needs human source intent, then rescan and compare the reports after the approved source-side change.

Example:

> Scan the target, read the selected block with `docx_read_slice`, stop with a `docx_handoff` packet for any ambiguous finding, then rescan and compare the before and after reports without claiming an unsupported DOCX rewrite.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent consumes stable document and block identities, locations, and rule evidence without rewriting text or mutating the DOCX archive. It stops on unsupported formats, stale hashes, or configured size and archive limits instead of guessing at document semantics.

## Agent Capabilities

- Detect heading-level jumps, empty headings, and duplicate explicit or generated heading IDs.
- Detect broken local anchors and relative links, malformed GFM table delimiters, and row column-count mismatches.
- Detect code fences without a language and return actionable review disposition for ambiguous fixes.
- Expose embedded Mermaid blocks with a shared diagram target ID, content hash, source range, and surrounding heading for direct DIAGRAM-X-RAY correlation.
- Read a Markdown heading subtree or one DOCX block by stable ID with hash-lock, character/block limits, Unicode-safe truncation, and reference-resolution controls.
- Produce a human handoff packet with deterministic questions, choices, target blocks, and source-side agent instructions for ambiguous findings.
- Inspect DOCX relationships, invalid numbering references, headers, footers, images, sections, tables, and paragraphs.
- Reject over-limit inputs before trusted parsing and return stable line and source evidence.

## Agent Inputs and Outputs

- Input: Markdown, `.docx`.
- Tools: `docx_scan`, `docx_scan_workspace`, `docx_read_slice`, `docx_handoff`, and `docx_diff_scans`.
- Output: structured findings, bounded document slices, human question packets, and verification diffs.
- Verification: save the before report, apply the approved source-side action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs slice <target> --block <block-id> --max-chars 24000 --max-blocks 200 --resolve-references
node dist/cli.cjs handoff <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

The `handoff` command exits with code `1` when human decisions remain. MCP tools are the authoritative agent interface; CLI output uses the same JSON contracts.

## Safety Boundary

- Scanning and static analysis stay local.
- Read-only scans do not mutate the source artifact.
- Slice reads use the latest stable block ID and can reject stale `expectedTargetHash` values.
- Human handoff packets request source intent but never mutate the document or invent a decision.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Regeneration or correction belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

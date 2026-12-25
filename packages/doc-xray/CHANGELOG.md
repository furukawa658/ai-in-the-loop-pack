# Changelog

## 0.3.1 - 2026-12-25

- Updated Marketplace discovery metadata and README acquisition guidance.

## 0.3.0 - 2026-12-21

- Add `docx_read_slice` to read a Markdown heading subtree or one DOCX block by stable ID with hash locking, reference resolution, Unicode-safe character limits, and block-count limits.
- Add `docx_handoff` and the CLI `handoff` command to turn ambiguous findings into deterministic human question packets without modifying the source.
- Expose slice and handoff workflows through MCP and CLI JSON contracts.
- Fix DOCX visible-text extraction for text nested in `w:r/w:t` nodes, relationship-part reporting, bidirectional relationship checks, external-link handling, and deterministic relationship/numbering anomaly order.
- Enforce source-byte preflight, XML-depth, expanded-ZIP, MCP hard limits, bounded workspace discovery, and bounded slice/handoff metadata before unbounded data enters memory or JSON output.
- Resolve DOCX package relationships by OPC base-part rules, preserve external targets, and report malformed parts and reverse-missing relationships.
- Report malformed internal anchors as findings instead of terminating a scan.
- Reject stale hashes, empty required CLI values, malformed MCP slice options, and unknown slice arguments instead of silently disabling safety checks.
- Defer direct DOCX patching and cross-format parity until their ownership, rollback, and structural-comparison contracts are explicit.

## 0.2.4 - 2026-12-10

- Correlate embedded Mermaid findings with DIAGRAM-X-RAY through a shared target ID, content hash, source range, and heading context.
- Detect empty headings, missing code-fence languages, and broken relative Markdown links.
- Attach review disposition to ambiguous Markdown findings so agents know when to stop before editing.

## 0.2.3 - 2026-12-08

- Added a feature spotlight GIF to the Marketplace README first view.

## 0.2.2 - 2026-12-07

- Integrate Mermaid fence diagnostics into Markdown scans through shared X-RAY rules.
- Preserve original Markdown source lines in scan reports and VS Code diagnostics.
- Detect unclosed Mermaid fences without scanning unrelated code fences.

## 0.2.1 - 2026-12-07

- Reframed the Marketplace README and package metadata around AI-agent MCP use, and synchronized the MCP server version with the package version.

## 0.2.0

- Move DOCX ZIP/XML extraction into a bundled Rust/WebAssembly core while retaining Markdown, VS Code, CLI, MCP, and reporting in TypeScript.
- Preserve the configured archive entry, expanded byte, XML entity, and source byte limits.
- Reduce bundled CLI, MCP, and extension JavaScript from about 164 KB to about 21 KB by removing the TypeScript OpenXML scanner from production bundles.
- On the 10,000-paragraph benchmark, the production core records a 37.923 ms median, 46.817 ms p95, and 156,164 KB peak RSS: 35.2%, 48.7%, and 51.6% reductions from the TypeScript investigation baseline.
- Add a 145,763-byte optimized WASM core and keep Rust source and build output out of the VSIX package.
- Package DOC-X-RAY 0.2.0 as a VSIX of approximately 314 KB.
- Add extracted-VSIX CLI and MCP smoke coverage for the packaged WASM path.

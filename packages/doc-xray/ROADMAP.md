# DOC-X-RAY Roadmap

## v0.3.0

- Add `docx_read_slice` for Markdown heading subtrees and single DOCX blocks.
- Add `docx_handoff` for deterministic human question packets on ambiguous findings.
- Preserve the read-only DOC-X-RAY safety boundary.
- Fix DOCX paragraph text extraction through nested `w:r/w:t` nodes.

## Next

### Cross-format parity verification

Add `docx_verify_parity` only after the DOCX scanner exposes source order, heading levels, table row/column dimensions, and Mermaid representations comparable with Markdown.

### SARIF and audit summaries

Add SARIF output and a compact evidence summary after stable result IDs and locations are defined for every DOCX block type.

### Golden template profiles

Add profile extraction only after comparing multiple verified documents establishes which template attributes are stable rules and which values are document-specific.

## Deferred

### Direct DOCX patching

`docx_patch` remains deferred. DOC-X-RAY is currently a read-only evidence tool, and direct OpenXML mutation would require a separate ownership model, concurrency contract, rollback boundary, and human approval policy.

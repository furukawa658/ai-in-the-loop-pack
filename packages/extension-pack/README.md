# AI-IN-THE-LOOP PACK

[Japanese version](README.ja.md)

A suite of X-ray extensions for scanning AI-generated or AI-edited artifacts, representing findings as structured data, and guiding verifiable corrections.

Version 0.4.0 of this pack includes four published extensions:

- `ShunsukeF.slidex-ray`: scans PPTX layout findings and provides a bounded, reversible geometry repair path.
- `ShunsukeF.sheet-xray`: scans XLSX and CSV formula, reference, cycle, merge, and clipping findings without modifying source files.
- `ShunsukeF.doc-xray`: scans Markdown and DOCX structure, links, tables, relationships, numbering, and OpenXML safety boundaries.
- `ShunsukeF.pipe-xray`: statically scans GitHub Actions for dependency, pinning, permission, path, cache, and timeout risks without executing workflows.

All extensions provide CLI and stdio MCP access, VS Code commands, Problems diagnostics, and structured AI reports. See each extension's Marketplace page for detailed usage.

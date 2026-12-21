[![Repository](https://img.shields.io/badge/source-GitHub-24292f)](https://github.com/furukawa658/ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# OCR-X-RAY

**For AI agents that need deterministic text, table, and bounding-box evidence from screenshots and scanned PDFs.**

OCR-X-RAY converts workspace images and scanned PDF pages through a bundled Windows x64 native OCR pipeline. It returns machine-readable findings, glossary corrections, and searchable Markdown sidecars instead of asking the agent to guess from pixels.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray)

## Quick Start

1. Install and approve `ShunsukeF.ocr-xray` in VS Code.
2. Open a trusted workspace on Windows x64 with the required Windows OCR language installed.
3. Ask an AI agent to call `#ocrx_read` with an image or scanned PDF path.

```text
#ocrx_read docs/error-screen.png
#ocrx_read specs/scanned-manual.pdf pages="1-3,5"
#ocrx_scan evidence/checkout.png expectTexts=["Order Confirmed"]
```

## Main Workflow

```text
visual asset
  -> local Windows OCR
  -> word bounding boxes and table reconstruction
  -> repository glossary correction
  -> OCR-X-RAY ScanResult
  -> bounded sidecar or redacted-copy repair
  -> rescan
```

### Repository Grounding

`#ocrx_glossary` indexes Markdown, text, CSV, and source identifiers with `blake3` and a local SQLite cache at `.ocr-xray/glossary.db`. OCR corrections use visual-similarity weighted edit distance and require a unique candidate. Context annotations include exact source file and line information.

### Deterministic Visual Evidence

`#ocrx_read` returns glossary-corrected Markdown, reconstructed Markdown tables, OCR word bounding boxes, source references, and sensitive-text candidates. Scanned PDFs are processed page by page with a bounded 1-based range such as `1-3,5`.

### Safe Healing

`#ocrx_heal` creates `<asset>.ocr.md` so later agent turns can read plain text. For raster images, detected PII or secret candidates are copied into a separate `.redacted.*` file. The original image and PDF are not modified. OCR-X-RAY returns a rescan result after the operation.

## Agent Tools

| Tool | Input | Result |
| --- | --- | --- |
| `ocrx_read` | `path`, optional `pages` | Corrected Markdown, table reconstruction, and repository context |
| `ocrx_scan` | `paths`, optional `pages`, `expectTexts` | X-RAY `ScanResult` with `OCR-001` through `OCR-007` |
| `ocrx_heal` | `paths`, `sidecar`, `redactPii` | Sidecar and separate redaction copy, then verification scan |
| `ocrx_glossary` | `action: build` | Incremental glossary update count and term count |

The extension also contributes a local stdio MCP server so external agents can call the same four tools.

## Diagnostic Rules

| Code | Severity | Condition | Bounded action |
| --- | --- | --- | --- |
| `OCR-001` | Warning | Likely garbled OCR characters | Report the word and bounding box |
| `OCR-002` | Info | Searchable `.ocr.md` sidecar is missing | Generate a sidecar |
| `OCR-003` | Error | Email, API-key, or password-pattern candidate is detected | Create a separate redacted copy |
| `OCR-004` | Error | Expected rendered text is missing | Report the missing string |
| `OCR-005` | Warning | OCR text uniquely matches a repository term by visual similarity | Use the corrected term in the sidecar |
| `OCR-006` | Info | An OCR identifier has no repository definition | Report the unresolved identifier |
| `OCR-007` | Warning | Table cells do not align to inferred columns | Report the row and reconstructed table |

## Commands and Settings

- `OCR-X-RAY: Scan Active Image or PDF`
- `OCR-X-RAY: Scan Workspace Visual Assets`
- `OCR-X-RAY: Rebuild Repository Glossary`
- `OCR-X-RAY: Create Sidecar and Safe Redaction Copy`

| Setting | Default | Purpose |
| --- | --- | --- |
| `ocrXray.binaryPath` | empty | Custom Windows native binary path |
| `ocrXray.autoScanOnSave` | `false` | Scan changed visual assets automatically |
| `ocrXray.maxPdfPagesOnSave` | `10` | Limit pages processed by automatic PDF scanning |

## Privacy and Limits

- OCR runs locally through `Windows.Media.Ocr` and `Windows.Data.Pdf`.
- The extension does not upload image, PDF, OCR, or glossary content.
- Version 0.1 supports Windows x64 only. The recognized language must be installed in Windows.
- OCR confidence is not exposed by `Windows.Media.Ocr`; `OCR-001` reports deterministic garbled-character heuristics rather than a fabricated confidence score.
- PII detection is a candidate detector, not a guarantee. Review the generated copy before distribution.
- PDF healing creates a sidecar. It does not rewrite or redact the original PDF.
- Clipboard image capture and non-Windows native OCR are not included in version 0.1.

## Standalone CLI

```powershell
ocr-xray scan docs/screen.png --root .
ocr-xray read specs/scanned.pdf --root . --pages 1-3
ocr-xray heal docs/error.png --root .
ocr-xray glossary --root .
```

## Part of AI-IN-THE-LOOP PACK

OCR-X-RAY complements the other X-ray extensions in [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) by covering images and scanned PDFs.

## License

Apache License 2.0.

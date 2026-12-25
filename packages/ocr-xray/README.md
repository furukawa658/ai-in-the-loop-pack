[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ocr-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ocr-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![OCR-X-RAY screenshot to Markdown demo](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/ocr-xray/media/ocr-xray-demo.gif)

# OCR-X-RAY

**Turn Japanese screenshots, clipboard images, and scanned PDFs into local, searchable Markdown for people and AI agents.**

OCR-X-RAY runs through bundled Windows OCR. It combines Japanese and English recognition when available, removes OCR-created Japanese word spacing, reconstructs tables, grounds technical terms in repository sources, and creates separate redaction copies for detected sensitive text.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray)

## Quick Start

1. Install `ShunsukeF.ocr-xray` and open a trusted Windows x64 workspace with Japanese and English OCR languages installed.
2. Copy a screenshot, then run **OCR-X-RAY: Read Clipboard Image as Markdown**.
3. Right-click an image or PDF and choose **OCR-X-RAY: Copy OCR as Markdown**, or run **Convert Folder to Markdown** for batch output.
4. In Copilot Chat, reference `#ocrx_read`, `#ocrx_scan`, `#ocrx_heal`, or `#ocrx_glossary`.

```text
#ocrx_read docs/error-screen.png
#ocrx_read specs/scanned-manual.pdf pages="1-3,5"
#ocrx_scan evidence/checkout.png expectTexts=["受注確定完了"]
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

- `OCR-X-RAY: Read Clipboard Image as Markdown`
- `OCR-X-RAY: Copy OCR as Markdown`
- `OCR-X-RAY: Convert Folder to Markdown`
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
- Version 0.2 supports Windows x64 only. Japanese and English are recognized together when both are installed; another available Windows OCR language is used as fallback.
- OCR confidence is not exposed by `Windows.Media.Ocr`; `OCR-001` reports deterministic garbled-character heuristics rather than a fabricated confidence score.
- PII detection is a candidate detector, not a guarantee. Review the generated copy before distribution.
- PDF healing creates a sidecar. It does not rewrite or redact the original PDF.
- Clipboard image capture uses the bundled Windows native binary. Non-Windows native OCR is not included in version 0.2.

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

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)

# AI-IN-THE-LOOP PACK

[![Visual Studio Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.ai-in-the-loop-pack?style=flat-square&label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.ai-in-the-loop-pack?style=flat-square)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/github/license/furukawa658/ai-in-the-loop-pack?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

[Japanese version](README.ja.md)

**Stop manually debugging AI-generated artifacts.** AI-IN-THE-LOOP PACK scans AI-generated or AI-edited slides, spreadsheets, documents, and CI/CD workflows, returns structured findings, and guides verifiable corrections.

## Why This Pack?

AI agents can create `.pptx`, `.xlsx`, `.csv`, `.docx`, Markdown, and GitHub Actions files quickly, but they can also introduce silent defects such as overlapping slide elements, broken formulas, unsafe OpenXML, invalid document relationships, or excessive CI permissions.

This pack closes the loop between generation and deterministic verification:

```text
AI agent generates or edits an artifact
                  |
                  v
X-ray scans the artifact -> VS Code Problems and structured reports
                  |
                  v
AI agent applies a targeted, verifiable correction
                  |
                  v
X-ray rescans and classifies resolved, remaining, or regressed findings
```

## Included Extensions (v0.4.0)

Installing this pack installs all four published X-ray extensions.

| Extension | Target formats | What it detects or repairs |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | Layout overflows, overlaps, misalignment, and safe-margin findings. Provides bounded, reversible geometry repair paths. |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`, `.csv` | Formula errors, broken references, cycles, merge hazards, and clipping risks. Scanning is read-only. |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.md`, `.docx` | Document structure, broken links, tables, relationships, list numbering, and OpenXML safety boundaries. |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions `.yml`, `.yaml` | Dependency, pinning, permission, path, cache, and timeout risks without executing workflows. |

## Key Capabilities

- **MCP ready:** Every extension exposes stdio MCP access so compatible AI agents can inspect findings and use structured evidence during correction.
- **CLI and CI/CD friendly:** Run scans from the command line and include checks in automated workflows.
- **Native VS Code integration:** Use extension commands, automatic scan settings, the Problems panel, and AI-ready reports from VS Code.
- **Safe by default:** Scanning is read-only. Supported repair operations use explicit targets and bounded, reversible paths.

## Install

1. Open VS Code.
2. Press `Ctrl+P` on Windows or Linux, or `Cmd+P` on macOS.
3. Paste the following command and press Enter.

```text
ext install ShunsukeF.ai-in-the-loop-pack
```

After installation, open a supported artifact or run the extension's scan command. See each Marketplace page above for command-line options, MCP setup, rules, and extension-specific settings.

## Feedback

Report bugs and request features in the [GitHub repository](https://github.com/furukawa658/ai-in-the-loop-pack/issues).

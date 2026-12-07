[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# AI-IN-THE-LOOP PACK

VS Code users and AI agents need to verify generated presentations, spreadsheets, documents, PDFs, diagrams, MDX, Playwright tests, Java, and GitHub Actions workflows when defects can survive a successful generation step.

Install nine X-ray extensions together to get deterministic scans, structured findings, and bounded repair workflows, then confirm corrections with a rescan.

## Quick Start

1. Install the pack: `ext install ShunsukeF.ai-in-the-loop-pack`.
2. Open a supported artifact in VS Code.
3. Run the matching X-ray scan command, review **Problems**, and rescan after a supported repair.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Marketplace status

| Extension | Version | Installs |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) |

## Current 0.7 series

- **PDF-X-RAY:** Scan font embedding, text boundaries, blank pages, local links, metadata, and effective raster-image DPI. Apply bounded blank-page and metadata repairs, scan a workspace, and compare reports.
- **DIAGRAM-X-RAY:** Scan Mermaid labels, node identities, flow direction, SVG text boundaries, and label collisions. Apply bounded Mermaid source repairs, scan a workspace, and compare reports.
- **MDX-X-RAY:** Scan MDX compilation, JSX boundaries, frontmatter, imports, headings, links, and code fences. Apply the bounded MDX-002 blank-line repair and compare reports.
- **PLAYWRIGHT-X-RAY:** Scan JavaScript and TypeScript Playwright tests for flaky waits, brittle locators, missing awaits, weak assertions, and self-repair mutation. Apply bounded, assertion-preserving source repairs.
- **JAVA-X-RAY:** Scan Java 17/21 and Spring Boot 3/JPA source for resource, exception, transaction, concurrency, Optional, SQL, and architecture defects. Apply the three bounded source repairs defined by the extension.
- **Complete nine-extension suite:** Install the Pack once to receive every X-ray extension listed in this table.

## Why use AI-IN-THE-LOOP PACK?

AI agents can generate `.pptx`, `.xlsx`, `.csv`, `.docx`, Markdown, PDF, Mermaid, SVG, and GitHub Actions `.yml` files quickly. They can still introduce defects that look correct at first glance:

- PowerPoint elements overlap, overflow, or move outside safe margins.
- Excel formulas contain broken references, cycles, merge hazards, or clipping.
- Word and Markdown documents contain broken links, invalid relationships, or unstable structures.
- PDFs contain unembedded fonts, blank pages, local links, exposed metadata, or low-DPI image placement.
- Mermaid and SVG diagrams contain invalid labels, duplicate node IDs, dense flows, or text-boundary defects.
- GitHub Actions workflows contain unsafe permissions, unpinned dependencies, invalid paths, or missing timeout controls.

The pack closes the generation-and-verification loop:

```text
AI agent generates or edits an artifact
                  |
                  v
X-ray scan -> VS Code Problems and structured findings
                  |
                  v
AI agent applies a targeted correction
                  |
                  v
X-ray rescan -> resolved, remaining, or regressed findings
```

## Included extensions

Installing this pack installs all nine X-ray extensions.

| Extension | Target formats | Main checks |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | Detects PowerPoint layout overflow, overlap, misalignment, and safe-margin defects. Provides bounded, reversible geometry and typography repairs. |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`, `.csv` | Validates formulas, references, cycles, merged-cell hazards, and spreadsheet clipping risks with read-only scans. |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, `.md` | Validates document structure, links, tables, list numbering, relationships, headers, footers, images, and OpenXML boundaries. |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | `.yml`, `.yaml` | Checks GitHub Actions dependencies, permissions, pinning, paths, caches, timeouts, jobs, and workflow structure without running the workflow. |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `.pdf` | Checks font embedding, text boundaries, blank pages, local links, metadata, and effective image DPI. Applies bounded blank-page and metadata repairs. |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | `.mmd`, `.mermaid`, `.md`, `.svg` | Checks Mermaid labels and identities, dense flows, SVG text boundaries, and label collisions. Applies bounded Mermaid source repairs. |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `.mdx` | Checks compilation, JSX boundaries, frontmatter, imports, components, headings, links, and code fences. Applies the bounded MDX-002 blank-line repair. |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | `*.spec.*`, `*.test.*` | Checks flaky waits, brittle locators, missing awaits, weak assertions, and self-repair mutation. Applies bounded, assertion-preserving source repairs. |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | `.java` | Checks resource lifetime, exception context, Spring/JPA transaction and N+1 patterns, mutable singleton state, Optional misuse, dynamic SQL, and layer or package drift. Applies bounded Java source repairs. |

## Built for AI agents and developers

- **VS Code diagnostics:** Review findings in the Problems panel and use commands exposed by each extension.
- **Structured MCP results:** Compatible VS Code AI clients discover the bundled local stdio MCP servers automatically. Agents receive stable IDs, locations, evidence, and rule-specific findings instead of screenshots alone.
- **CLI and CI/CD checks:** Run extension-specific command-line scans in local workflows and automated pipelines.
- **Bounded correction:** Scans are read-only by default. Extensions that support repair limit changes to explicit targets and expose verification or rollback paths.
- **Before-and-after verification:** Compare scans and classify findings as resolved, remaining, or regressed.

## MCP integration

In VS Code, the installed extensions register their local stdio MCP servers with compatible clients. No manual server configuration is required.

Standalone MCP clients can launch the bundled server documented on each extension's Marketplace page. Use the server belonging to the artifact type you want to inspect:

- SLIDEX-RAY for PowerPoint scan, patch, diff, heal, and rollback tools.
- SHEET-X-RAY for workbook and CSV scan, workspace scan, and report diff tools.
- DOC-X-RAY for Markdown and Word document structure scan and report tools.
- PIPE-X-RAY for GitHub Actions workflow analysis tools.
- PDF-X-RAY for PDF scan, bounded repair, workspace scan, and report diff tools.
- DIAGRAM-X-RAY for Mermaid and SVG scan, bounded source repair, workspace scan, and report diff tools.
- MDX-X-RAY for MDX scan, bounded blank-line repair, workspace scan, and report diff tools.
- PLAYWRIGHT-X-RAY for Playwright test scan, bounded source repair, workspace scan, mutation guard, and report diff tools.
- JAVA-X-RAY for Java source scan, bounded repair, workspace package-cycle analysis, report diff, and rule explanation tools.

## Typical use cases

- Validate AI-generated presentation layouts before distributing a deck.
- Check generated spreadsheet formulas and references before business review.
- Verify AI-edited Word or Markdown structure without mutating the source document.
- Detect PDF font, page, link, metadata, and image-quality defects before distribution.
- Validate generated Mermaid and SVG structure before embedding diagrams in a deliverable.
- Gate generated GitHub Actions workflows before merge without executing them.
- Detect Java resource, concurrency, Spring/JPA, SQL, and architecture defects without starting a Java build.
- Give GitHub Copilot or another MCP-capable agent deterministic evidence for its next correction.

## Feedback

Report bugs and request features in the [GitHub repository](https://github.com/furukawa658/ai-in-the-loop-pack/issues).
